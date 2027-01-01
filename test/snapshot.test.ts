import { describe, it, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { extractFile, buildIndex, loadSnapshot, SNAPSHOT_PATH, isConditionalKey, parseBuildMessage } from '../src/apidata.js';

// The exact UnitHealth entry as it appears in
// Interface/AddOns/Blizzard_APIDocumentationGenerated/UnitDocumentation.lua on the live branch.
const UNIT_DOC = `
local Unit =
{
	Name = "Unit",
	Type = "System",
	Namespace = nil,

	Functions =
	{
		{
			Name = "UnitHealth",
			Type = "Function",
			SecretReturns = true,
			SecretArguments = "AllowedWhenUntainted",

			Arguments =
			{
				{ Name = "unit", Type = "UnitTokenPvPRestrictedForAddOns", Nilable = false },
				{ Name = "usePredicted", Type = "bool", Nilable = false, Default = true },
			},

			Returns =
			{
				{ Name = "result", Type = "number", Nilable = false },
			},
		},
		{
			Name = "UnitHealthMax",
			Type = "Function",
			SecretWhenUnitHealthMaxRestricted = true,
			SecretArguments = "AllowedWhenUntainted",

			Returns =
			{
				{ Name = "result", Type = "number", Nilable = false },
			},
		},
	},

	Tables =
	{
		{
			Name = "SpellCooldownInfo",
			Type = "Structure",
			Fields =
			{
				{ Name = "startTime", Type = "number", Nilable = false },
				{ Name = "isEnabled", Type = "bool", Nilable = false, NeverSecret = true },
			},
		},
	},
};

APIDocumentation:AddDocumentationTable(Unit);
`;

describe('snapshot parser', () => {
  it('reads SecretReturns, SecretArguments, arguments and returns off the real entry shape', () => {
    const { functions } = extractFile(UNIT_DOC, 'UnitDocumentation.lua');
    const unitHealth = functions.find((f) => f.name === 'UnitHealth')!;
    expect(unitHealth).toBeDefined();
    expect(unitHealth.secretReturns).toBe(true);
    expect(unitHealth.secretArguments).toBe('AllowedWhenUntainted');
    expect(unitHealth.system).toBe('Unit');
    expect(unitHealth.args).toEqual([
      { name: 'unit', type: 'UnitTokenPvPRestrictedForAddOns', nilable: false },
      { name: 'usePredicted', type: 'bool', nilable: false },
    ]);
    expect(unitHealth.returns).toEqual([{ name: 'result', type: 'number', nilable: false }]);
  });

  it('records SecretWhen* markers as conditional rather than always-secret', () => {
    const { functions } = extractFile(UNIT_DOC, 'UnitDocumentation.lua');
    const max = functions.find((f) => f.name === 'UnitHealthMax')!;
    expect(max.secretReturns).toBe(false);
    expect(max.conditional).toEqual(['SecretWhenUnitHealthMaxRestricted']);
  });

  it('records NeverSecret markers on structure fields', () => {
    const { structures } = extractFile(UNIT_DOC, 'UnitDocumentation.lua');
    const cd = structures.find((s) => s.name === 'SpellCooldownInfo')!;
    expect(cd.annotated).toBe(true);
    expect(cd.fields.isEnabled.neverSecret).toBe(true);
    expect(cd.fields.startTime.neverSecret).toBeUndefined();
  });

  it('classifies conditional marker keys', () => {
    expect(isConditionalKey('SecretWhenCooldownsRestricted')).toBe(true);
    expect(isConditionalKey('SecretInChatMessagingLockdown')).toBe(true);
    expect(isConditionalKey('SecretReturnsForAspect')).toBe(true);
    expect(isConditionalKey('SecretReturns')).toBe(false);
    expect(isConditionalKey('SecretArguments')).toBe(false);
  });

  it('keys the index by bare name and by Namespace.Name', () => {
    const index = buildIndex([
      {
        functions: [
          {
            name: 'GetSpellCooldown',
            namespace: 'C_Spell',
            system: 'Spell',
            secretReturns: false,
            conditional: ['SecretWhenCooldownsRestricted'],
            secretArguments: 'AllowedWhenTainted',
            args: [],
            returns: [{ name: 'info', type: 'SpellCooldownInfo', nilable: false }],
          },
        ],
        structures: [],
      },
    ]);
    expect(index.functions['C_Spell.GetSpellCooldown']).toBeDefined();
    expect(index.functions.GetSpellCooldown.viaNamespace).toBe('C_Spell');
  });

  it('rejects Lua it cannot parse instead of returning a partial result', () => {
    expect(() => extractFile('local Unit = { Name = ', 'bad.lua')).toThrow(/could not parse bad\.lua/);
  });
});

// One aspect-checking and one protected method, exactly as they appear in
// SimpleAnimGroupAPIDocumentation.lua and FrameAPICooldownDocumentation.lua at 12.1.5.
const WIDGET_DOC = `
local SimpleAnimGroupAPI =
{
	Name = "SimpleAnimGroupAPI",
	Type = "ScriptObject",

	Functions =
	{
		{
			Name = "IsPlaying",
			Type = "Function",
			ChecksForbiddenAspects = { { Argument = "self", Aspect = Enum.ForbiddenAspect.QueryAnimationProgress } },

			Returns =
			{
				{ Name = "isPlaying", Type = "bool", Nilable = false },
			},
		},
		{
			Name = "SetParent",
			Type = "Function",
			ChecksForbiddenAspects = { { Argument = "parent", Aspect = Enum.ForbiddenAspect.AddAnimations } },

			Arguments =
			{
				{ Name = "parent", Type = "SimpleAnimGroup", Nilable = false },
				{ Name = "order", Type = "number", Nilable = true },
			},
		},
		{
			Name = "SetCooldown",
			Type = "Function",
			IsProtectedFunction = true,

			Arguments =
			{
				{ Name = "start", Type = "Seconds", Nilable = false },
			},
		},
	},
};

APIDocumentation:AddDocumentationTable(SimpleAnimGroupAPI);
`;

describe('12.1.5 widget markers', () => {
  it('reads ChecksForbiddenAspects and resolves the argument position', () => {
    const { functions } = extractFile(WIDGET_DOC, 'SimpleAnimGroupAPIDocumentation.lua');
    const playing = functions.find((f) => f.name === 'IsPlaying')!;
    expect(playing.aspects).toEqual([{ aspect: 'QueryAnimationProgress', argument: 'self' }]);
    const parent = functions.find((f) => f.name === 'SetParent')!;
    expect(parent.aspects).toEqual([{ aspect: 'AddAnimations', argument: 'parent', index: 0 }]);
  });

  it('reads IsProtectedFunction', () => {
    const { functions } = extractFile(WIDGET_DOC, 'SimpleAnimGroupAPIDocumentation.lua');
    expect(functions.find((f) => f.name === 'SetCooldown')?.protectedFunction).toBe(true);
    expect(functions.find((f) => f.name === 'IsPlaying')?.protectedFunction).toBe(false);
  });

  it('keys them by system, because method names collide across widget types', () => {
    const index = buildIndex([extractFile(WIDGET_DOC, 'SimpleAnimGroupAPIDocumentation.lua')]);
    expect(index.widgets.SimpleAnimGroupAPI.IsPlaying.aspects?.[0].aspect).toBe('QueryAnimationProgress');
    expect(index.widgets.SimpleAnimGroupAPI.SetCooldown.protected).toBe(true);
    expect(index.widgets.SimpleAnimGroupAPI.SetParent.protected).toBeUndefined();
  });

  it('records NotAllowed and AllowedWhenUntainted secretArguments per system in widgets', () => {
    const doc = `
local LuaColorCurveObjectAPI = {
  Name = "LuaColorCurveObjectAPI",
  Type = "ScriptObject",
  Functions = {
    { Name = "AddPoint", Type = "Function", SecretArguments = "AllowedWhenUntainted" },
    { Name = "Evaluate", Type = "Function", SecretArguments = "AllowedWhenUntainted" },
    { Name = "EvaluateUnpacked", Type = "Function", SecretArguments = "AllowedWhenUntainted" },
    { Name = "ClearPoints", Type = "Function" },
  },
};
local LuaCurveObjectAPI = {
  Name = "LuaCurveObjectAPI",
  Type = "ScriptObject",
  Functions = {
    { Name = "AddPoint", Type = "Function", SecretArguments = "NotAllowed" },
    { Name = "Evaluate", Type = "Function", SecretArguments = "AllowedWhenUntainted" },
    { Name = "AllowedHelper", Type = "Function", SecretArguments = "AllowedWhenTainted" },
  },
};
APIDocumentation:AddDocumentationTable(LuaColorCurveObjectAPI);
APIDocumentation:AddDocumentationTable(LuaCurveObjectAPI);
`;
    const index = buildIndex([extractFile(doc, 'CurveDocumentation.lua')]);
    expect(index.widgets.LuaColorCurveObjectAPI.AddPoint.secretArguments).toBe('AllowedWhenUntainted');
    expect(index.widgets.LuaColorCurveObjectAPI.Evaluate.secretArguments).toBe('AllowedWhenUntainted');
    expect(index.widgets.LuaColorCurveObjectAPI.EvaluateUnpacked.secretArguments).toBe('AllowedWhenUntainted');
    expect(index.widgets.LuaColorCurveObjectAPI.ClearPoints).toBeUndefined();
    expect(index.widgets.LuaCurveObjectAPI.AddPoint.secretArguments).toBe('NotAllowed');
    expect(index.widgets.LuaCurveObjectAPI.Evaluate.secretArguments).toBe('AllowedWhenUntainted');
    expect(index.widgets.LuaCurveObjectAPI.AllowedHelper).toBeUndefined();
  });

  it('reads the patch and build out of the mirror commit message', () => {
    expect(parseBuildMessage('12.1.5 (69594)')).toEqual({ patch: '12.1.5', build: 69594 });
    expect(parseBuildMessage('12.1.0 (69587)\n\nmore text')).toEqual({ patch: '12.1.0', build: 69587 });
    expect(parseBuildMessage('no build here')).toEqual({ patch: null, build: null });
    expect(parseBuildMessage(undefined)).toEqual({ patch: null, build: null });
  });
});

// The shape of IntlDocumentation.lua at 12.1.5 build 69952, cut down. A function names its
// precondition with `Name = true`; the definition may sit in another file entirely.
const INTL_DOC = `
local Intl =
{
	Name = "Intl",
	Type = "System",
	Namespace = "C_Intl",

	Functions =
	{
		{
			Name = "Transliterate",
			Type = "Function",
			MayReturnNothing = true,
			TransliteratorAllowed = true,
			SecretArguments = "AllowedWhenTainted",

			Arguments =
			{
				{ Name = "text", Type = "cstring", Nilable = false },
				{ Name = "transliteratorID", Type = "cstring", Nilable = false },
			},
		},
		{
			Name = "ToUpper",
			Type = "Function",
			SecretArguments = "AllowedWhenTainted",
		},
	},
};

APIDocumentation:AddDocumentationTable(Intl);
`;

const PREDICATES_DOC = `
local IntlPredicates =
{
	Name = "IntlPredicates",
	Type = "System",

	Predicates =
	{
		{
			Name = "TransliteratorAllowed",
			Type = "Precondition",
			FailureMode = "ReturnNothing",
			Documentation = { "Prevents Remove and Null transliterators when used with secret text arguments." },
		},
		{
			Name = "SecretWhenSomething",
			Type = "Secret",
		},
	},
};

APIDocumentation:AddDocumentationTable(IntlPredicates);
`;

describe('preconditions', () => {
  it('reads Precondition predicates and skips the other predicate types', () => {
    const { preconditions } = extractFile(PREDICATES_DOC, 'IntlPredicatesDocumentation.lua');
    expect(preconditions).toEqual([
      {
        name: 'TransliteratorAllowed',
        failureMode: 'ReturnNothing',
        documentation: 'Prevents Remove and Null transliterators when used with secret text arguments.',
      },
    ]);
  });

  it('matches a function to a precondition defined in another file', () => {
    const index = buildIndex([
      extractFile(INTL_DOC, 'IntlDocumentation.lua'),
      extractFile(PREDICATES_DOC, 'IntlPredicatesDocumentation.lua'),
    ]);
    expect(index.functions['C_Intl.Transliterate'].preconditions).toEqual(['TransliteratorAllowed']);
    expect(index.functions['C_Intl.Transliterate'].secretArguments).toBe('AllowedWhenTainted');
    expect(index.functions['C_Intl.ToUpper'].preconditions).toBeUndefined();
    expect(index.preconditions.TransliteratorAllowed.failureMode).toBe('ReturnNothing');
  });

  it('ignores a true flag that names no precondition', () => {
    const index = buildIndex([extractFile(INTL_DOC, 'IntlDocumentation.lua')]);
    expect(index.functions['C_Intl.Transliterate'].preconditions).toBeUndefined();
  });
});

describe('vendored snapshot', () => {
  it('is real Blizzard data with UnitHealth.secretReturns === true', async () => {
    const api = await loadSnapshot();
    expect(api.functions.UnitHealth.secretReturns).toBe(true);
    expect(api.functions.UnitHealth.returns[0].type).toBe('number');
  });

  it('carries more than 5000 documented functions and at least one SecretReturns entry', async () => {
    const api = await loadSnapshot();
    expect(api.functionCount).toBeGreaterThan(5000);
    expect(api.secretReturnCount).toBeGreaterThanOrEqual(1);
    const secret = Object.entries(api.functions).filter(([, v]) => v.secretReturns);
    expect(secret.length).toBeGreaterThanOrEqual(1);
  });

  it('carries the conditional markers the regression fixtures depend on', async () => {
    const api = await loadSnapshot();
    expect(api.functions['C_Spell.GetSpellCooldown'].conditional).toContain('SecretWhenCooldownsRestricted');
    expect(api.functions['C_LFGList.GetSearchResultInfo'].conditional).toContain('SecretInChatMessagingLockdown');
    expect(api.structures.SpellCooldownInfo.fields.isEnabled.neverSecret).toBe(true);
    expect(api.structures.LfgSearchResultData.fields.activityIDs.neverSecret).toBeUndefined();
  });

  it('is the 12.1.7 documentation, with the markers the 12.1.5 and 12.1.7 rules read', async () => {
    const api = await loadSnapshot();
    expect(api.patch).toBe('12.1.7');
    expect(api.build).toBeGreaterThanOrEqual(71319);
    expect(api.widgets.SimpleAnimGroupAPI.IsPlaying.aspects).toContainEqual({
      aspect: 'QueryAnimationProgress',
      argument: 'self',
    });
    expect(api.widgets.SimpleAnimAPI.SetParent.aspects).toContainEqual({
      aspect: 'AddAnimations',
      argument: 'parent',
      index: 0,
    });
    for (const name of ['Clear', 'SetCooldown', 'SetCooldownDuration', 'SetCooldownFromDurationObject', 'SetCooldownFromExpirationTime', 'SetCooldownUNIX']) {
      expect(api.widgets.FrameAPICooldown[name].protected).toBe(true);
    }
  });

  // Patch 12.1.7 narrowed C_Intl secret arguments to the seven case/normalization/formatting helpers.
  it('carries the 12.1.7 C_Intl surface and its precondition', async () => {
    const api = await loadSnapshot();
    for (const allowed of ['ToUpper', 'ToLower', 'ToTitle', 'FoldCase', 'Normalize', 'FormatNumber', 'Transliterate']) {
      expect(api.functions[`C_Intl.${allowed}`].secretArguments, allowed).toBe('AllowedWhenTainted');
    }
    for (const blocked of ['CompareStrings', 'IsNormalized', 'GetDisplayName', 'CreateLocaleContext']) {
      expect(api.functions[`C_Intl.${blocked}`].secretArguments, blocked).toBe('AllowedWhenUntainted');
    }
    expect(api.functions['C_Intl.Transliterate'].preconditions).toEqual(['TransliteratorAllowed']);
    expect(api.preconditions.TransliteratorAllowed).toEqual({
      failureMode: 'ReturnNothing',
      documentation: 'Prevents Remove and Null transliterators when used with secret text arguments.',
    });
  });

  // No rule reads these yet; the snapshot carries them so one can.
  it('carries the texture aspects build 69952 added', async () => {
    const api = await loadSnapshot();
    const texture = api.widgets.SimpleTextureBaseAPI;
    for (const name of ['ClearSVG', 'SetColorTexture', 'SetSVG']) {
      expect(texture[name].aspects, name).toEqual([{ aspect: 'SetTexture', argument: 'self' }]);
    }
    expect(texture.GetRotation.aspects).toEqual([{ aspect: 'QueryRotation', argument: 'self' }]);
  });

  it('carries the globals patch 12.1.5 added', async () => {
    const api = await loadSnapshot();
    for (const name of ['math.clamp', 'math.lerp', 'math.round', 'string.contains', 'string.startswith', 'table.contains', 'table.keys', 'CreateFrameWithOptions']) {
      expect(api.functions[name], name).toBeDefined();
    }
    expect(api.functions['C_Weather.GetCurrentWeather']).toBeDefined();
    expect(Object.keys(api.functions).filter((k) => k.startsWith('C_Intl.')).length).toBeGreaterThan(20);
  });

  it('is valid JSON on disk', async () => {
    const raw = await readFile(SNAPSHOT_PATH, 'utf8');
    expect(() => JSON.parse(raw)).not.toThrow();
  });

  it('reports a clear error for a missing snapshot instead of throwing ENOENT', async () => {
    await expect(loadSnapshot('does/not/exist.json')).rejects.toThrow(/API snapshot missing/);
  });
});
