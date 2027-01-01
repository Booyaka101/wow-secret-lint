import { describe, it, expect, beforeAll } from 'vitest';
import { analyzeSource } from '../src/analyze.js';
import { loadSnapshot } from '../src/apidata.js';
import { RULE_IDS } from '../src/rules.js';
import type { AnalyzeOptions, ApiSnapshot } from '../src/types.js';

let api: ApiSnapshot;
beforeAll(async () => {
  api = await loadSnapshot();
});

function run(source: string, options: AnalyzeOptions = {}) {
  return analyzeSource(source, 'x.lua', api, options);
}
function ids(source: string, options: AnalyzeOptions = {}): string[] {
  return run(source, options).findings.map((f) => `${f.ruleId}@${f.line}`);
}

describe('forbidden operations', () => {
  it('WSL001 arithmetic', () => {
    expect(ids('local hp = UnitHealth("t")\nlocal x = hp / 2\n')).toEqual(['WSL001@2']);
    expect(ids('local hp = UnitHealth("t")\nlocal x = -hp\n')).toEqual(['WSL001@2']);
  });

  it('WSL002 comparison and equality', () => {
    expect(ids('local hp = UnitHealth("t")\nif hp < 5 then end\n')).toEqual(['WSL002@2']);
    expect(ids('local hp = UnitHealth("t")\nif hp == 5 then end\n')).toEqual(['WSL002@2']);
    expect(ids('local hp = UnitHealth("t")\nif hp ~= 5 then end\n')).toEqual(['WSL002@2']);
  });

  it('WSL003 calling a secret value', () => {
    expect(ids('local d = UnitCastingDuration("t")\nd()\n')).toEqual(['WSL003@2']);
  });

  it('WSL004 length operator', () => {
    expect(ids('local n = UnitSpellTargetName("t")\nlocal l = #n\n')).toEqual(['WSL004@2']);
  });

  it('WSL005 indexed access, indexed assignment and secret keys', () => {
    expect(ids('local hp = UnitHealth("t")\nlocal v = hp.field\n')).toEqual(['WSL005@2']);
    expect(ids('local hp = UnitHealth("t")\nhp.field = 1\n')).toEqual(['WSL005@2']);
    expect(ids('local hp = UnitHealth("t")\nlocal t = {}\nlocal v = t[hp]\n')).toEqual(['WSL005@3']);
    expect(ids('local hp = UnitHealth("t")\nlocal t = { [hp] = 1 }\n')).toEqual(['WSL005@2']);
  });

  it('WSL006 secret passed to an API that does not allow it', () => {
    const notAllowed = ids('local hp = UnitHealth("t")\nC_CVar.SetCVar("x", hp)\n');
    expect(notAllowed).toEqual(['WSL006@2']);
    const whenUntainted = ids('local hp = UnitHealth("t")\nUnitHealthMax(hp)\n');
    expect(whenUntainted).toEqual(['WSL006@2']);
  });

  it('WSL006 never fires on the guard functions themselves', () => {
    expect(ids('local hp = UnitHealth("t")\nif issecretvalue(hp) then end\n')).toEqual([]);
    expect(ids('local hp = UnitHealth("t")\nlocal v = scrubsecretvalues(hp)\n')).toEqual([]);
  });

  it('WSL006 flags tainted LuaColorCurveObject and LuaCurveObject method calls', () => {
    const evalUnpacked = run(
      'local hp = UnitHealth("target")\nlocal curve = C_CurveUtil.CreateColorCurve()\nbar:SetStatusBarColor(curve:EvaluateUnpacked(hp))\n',
      { strict: true }
    ).findings;
    expect(evalUnpacked).toHaveLength(1);
    expect(evalUnpacked[0].ruleId).toBe('WSL006');
    expect(evalUnpacked[0].severity).toBe('error');
    expect(evalUnpacked[0].line).toBe(3);
    expect(evalUnpacked[0].message).toContain(
      'secret value passed to curve:EvaluateUnpacked(), which is documented SecretArguments = "AllowedWhenUntainted" and addon code is always tainted'
    );

    expect(
      ids('local hp = UnitHealth("target")\nlocal curve = C_CurveUtil.CreateColorCurve()\ncurve:AddPoint(hp, CreateColor(1, 0, 0, 1))\n')
    ).toEqual(['WSL006@3']);
    expect(
      ids('local hp = UnitHealth("target")\nself.curve = C_CurveUtil.CreateColorCurve()\nself.curve:Evaluate(hp)\n')
    ).toEqual(['WSL006@3']);
    expect(
      ids('local hp = UnitHealth("target")\nC_CurveUtil.CreateCurve():Evaluate(hp)\n')
    ).toEqual(['WSL006@2']);
    expect(
      ids('local hp = UnitHealth("target")\nlocal curve = C_CurveUtil.CreateColorCurve()\ncurve:EvaluateUnpacked(hp)\n', { patch: '12.0' })
    ).toEqual(['WSL006@3']);
  });

  it('WSL006 reads widget secretArguments when present on a refreshed snapshot', () => {
    const refreshedApi: ApiSnapshot = {
      ...api,
      widgets: {
        ...api.widgets,
        LuaCurveObjectAPI: {
          Evaluate: { secretArguments: 'NotAllowed' },
        },
      },
    };
    const res = analyzeSource(
      'local hp = UnitHealth("target")\nlocal curve = C_CurveUtil.CreateCurve()\ncurve:Evaluate(hp)\n',
      'x.lua',
      refreshedApi,
      { strict: true }
    );
    expect(res.findings).toHaveLength(1);
    expect(res.findings[0].ruleId).toBe('WSL006');
    expect(res.findings[0].message).toContain('SecretArguments = "NotAllowed"');
  });

  it('WSL006 respects guards, AllowedWhenTainted curve helpers, reassignment, and untracked tables', () => {
    expect(
      ids('local hp = UnitHealth("target")\nlocal curve = C_CurveUtil.CreateColorCurve()\nif not issecretvalue(hp) then curve:EvaluateUnpacked(hp) end\n')
    ).toEqual([]);
    expect(
      ids('local secretBool = UnitInRange("target")\nC_CurveUtil.EvaluateColorFromBoolean(secretBool, c1, c2)\n')
    ).toEqual([]);
    expect(
      ids('local hp = UnitHealth("target")\nlocal curve = C_CurveUtil.CreateColorCurve()\ncurve = {}\ncurve:Evaluate(hp)\n')
    ).toEqual([]);
    expect(
      ids('local hp = UnitHealth("target")\nlocal myTable = { Evaluate = function() end }\nmyTable:Evaluate(hp)\n')
    ).toEqual([]);
    expect(
      ids('local hp = UnitHealth("target")\nlocal curve = C_CurveUtil.CreateColorCurve()\ncurve:ClearPoints()\ncurve:EvaluateUnpacked(0.5)\n')
    ).toEqual([]);
    expect(
      ids('local hp = UnitHealth("target")\nlocal function CreateCurve() return {} end\nlocal c = CreateCurve()\nc:Evaluate(hp)\n')
    ).toEqual([]);
  });

  // math.round and table.contains are indexed under their bare names too, and `round` is a
  // common helper name. The file's own function is what the call reaches.
  it('a function the file defines wins over a documented API of the same name', () => {
    expect(ids('local function round(v) return v end\nlocal x = round(UnitHealth("t"))\n', { strict: true })).toEqual([]);
    expect(ids('function contains(t, v) return false end\ncontains(UnitSpellTargetName("t"), "x")\n', { strict: true })).toEqual([]);
    expect(ids('local function UnitHealth() return 1 end\nlocal hp = UnitHealth("t")\nlocal x = hp * 2\n')).toEqual([]);
    expect(ids('local function round(v) return v + 0.5 end\nlocal x = round(UnitHealth("t"))\n')).toEqual(['WSL001@1']);
  });

  it('WSL007 errors on a documented bool secret and stays silent on a documented non-bool', () => {
    const bool = run('local r = UnitInRange("t")\nif r then end\n', { strict: true }).findings;
    expect(bool.map((f) => [f.ruleId, f.severity])).toEqual([['WSL007', 'error']]);
    expect(ids('local hp = UnitHealth("t")\nif hp then end\n')).toEqual([]);
    expect(ids('local n = UnitSpellTargetName("t")\nif n then end\n')).toEqual([]);
  });

  it('WSL008 combat log registration', () => {
    expect(ids('f:RegisterEvent("COMBAT_LOG_EVENT")\n')).toEqual(['WSL008@1']);
    expect(ids('f:RegisterEvent("COMBAT_LOG_EVENT_UNFILTERED")\n')).toEqual(['WSL008@1']);
    expect(ids('f:RegisterEvent("COMBAT_LOG_EVENT_INTERNAL_UNFILTERED")\n')).toEqual([]);
    expect(ids('f:RegisterEvent("PLAYER_LOGIN")\n')).toEqual([]);
  });

  it('tostring on a secret is a sanctioned sink, not a finding (WSL011 retired by live confirmation)', () => {
    const f = run('local hp = UnitHealth("t")\nlocal s = tostring(hp)\nprint(s)\n').findings;
    expect(f).toEqual([]);
  });
});

describe('guards', () => {
  const body = 'local x = hp * 2\n';
  it('issecretvalue clears taint in the false branch', () => {
    expect(ids(`local hp = UnitHealth("t")\nif not issecretvalue(hp) then\n${body}end\n`)).toEqual([]);
    expect(ids(`local hp = UnitHealth("t")\nif issecretvalue(hp) then else\n${body}end\n`)).toEqual([]);
  });

  it('issecretvalue in the true branch does not clear taint', () => {
    expect(ids(`local hp = UnitHealth("t")\nif issecretvalue(hp) then\n${body}end\n`)).toEqual(['WSL001@3']);
  });

  it('canaccessvalue clears taint in the true branch', () => {
    expect(ids(`local hp = UnitHealth("t")\nif canaccessvalue(hp) then\n${body}end\n`)).toEqual([]);
  });

  it('canaccesstable and issecrettable clear the whole table', () => {
    const src = 'local i = C_LFGList.GetSearchResultInfo(1)\nif canaccesstable(i) then\nlocal a = i.activityIDs[1]\nend\n';
    expect(ids(src)).toEqual([]);
  });

  it('hasanysecretvalues clears in the false branch', () => {
    expect(ids(`local hp = UnitHealth("t")\nif not hasanysecretvalues(hp) then\n${body}end\n`)).toEqual([]);
  });

  it('an early return guards the rest of the block', () => {
    expect(ids(`local hp = UnitHealth("t")\nif issecretvalue(hp) then return end\n${body}`)).toEqual([]);
  });

  it('an and-chain guards every operand', () => {
    const src =
      'local a = UnitHealth("t")\nlocal b = UnitGetIncomingHeals("t")\nif not issecretvalue(a) and not issecretvalue(b) then\nlocal x = a + b\nend\n';
    expect(ids(src)).toEqual([]);
  });

  it('a guard short-circuits into the right-hand side of the same condition', () => {
    const src = 'local hp = UnitHealth("t")\nif canaccessvalue(hp) and hp > 0 then end\n';
    expect(ids(src)).toEqual([]);
  });

  it("a frame's HasSecretValues clears the receiver and its fields", () => {
    const src = 'local f = {}\nf.hp = UnitHealth("t")\nif not f:HasSecretValues() then\nlocal x = f.hp * 2\nend\n';
    expect(ids(src)).toEqual([]);
  });

  it('HasSecretAspect works the same way', () => {
    const src = 'local f = {}\nf.hp = UnitHealth("t")\nif f:HasSecretAspect() then else\nlocal x = f.hp * 2\nend\n';
    expect(ids(src)).toEqual([]);
  });

  it('recognises an addon-defined guard wrapper by name', () => {
    // KkthnxUI ships `IsSecret`, BigWigs ships `self:IsSecret`.
    const decl = 'local hp = UnitHealth("t")\n';
    expect(ids(`${decl}if not IsSecret(hp) then local x = hp * 2 end\n`)).toEqual([]);
    expect(ids(`${decl}if not self:IsSecret(hp) then local x = hp * 2 end\n`)).toEqual([]);
    expect(ids(`${decl}if CanAccessHealth(hp) then local x = hp * 2 end\n`)).toEqual([]);
  });

  it('accepts a custom guard name that does not match the heuristic', () => {
    const src = 'local hp = UnitHealth("t")\nif not Locked(hp) then local x = hp * 2 end\n';
    expect(ids(src)).toEqual(['WSL001@2']);
    expect(ids(src, { secretGuards: ['Locked'] })).toEqual([]);
  });

  it('scrubsecretvalues and secretwrap launder the value', () => {
    expect(ids('local hp = scrubsecretvalues(UnitHealth("t"))\nlocal x = hp * 2\n')).toEqual([]);
    expect(ids('local hp = secretwrap(UnitHealth("t"))\nlocal x = hp * 2\n')).toEqual([]);
  });

  it('a bare scrubsecretvalues call clears the rest of the block', () => {
    expect(ids('local hp = UnitHealth("t")\nscrubsecretvalues(hp)\nlocal x = hp * 2\n')).toEqual([]);
  });
});

describe('propagation', () => {
  it('follows plain assignment', () => {
    expect(ids('local hp = UnitHealth("t")\nlocal a = hp\nlocal b = a * 2\n')).toEqual(['WSL001@3']);
  });

  it('follows a table field store and read back', () => {
    expect(ids('local t = {}\nt.hp = UnitHealth("u")\nlocal x = t.hp + 1\n')).toEqual(['WSL001@3']);
  });

  it('follows the return value of a file-local function', () => {
    const src = 'local function GetHP(u) return UnitHealth(u) end\nlocal x = GetHP("t") * 2\n';
    expect(ids(src)).toEqual(['WSL001@2']);
  });

  it('follows one level of call-argument passing', () => {
    const src = 'local function Scale(v) return v * 2 end\nlocal hp = UnitHealth("t")\nScale(hp)\n';
    expect(ids(src)).toEqual(['WSL001@1']);
  });

  it('honours multi-return positions', () => {
    // C_CombatText.GetCurrentEventInfo is SecretReturns; UnitInRange returns two secrets.
    const src = 'local a, b = UnitInRange("t")\nlocal x = b + 1\n';
    expect(ids(src)).toEqual(['WSL001@2']);
  });

  it('does not taint a shadowed inner local', () => {
    const src = 'local hp = UnitHealth("t")\ndo\nlocal hp = 4\nlocal x = hp * 2\nend\n';
    expect(ids(src)).toEqual([]);
  });

  it('clears taint when a variable is reassigned from a plain value', () => {
    expect(ids('local hp = UnitHealth("t")\nhp = 3\nlocal x = hp * 2\n')).toEqual([]);
  });

  it('treats string.format output as not secret', () => {
    const src = 'local hp = UnitHealth("t")\nlocal s = string.format("%d", hp)\nlocal n = #s\n';
    expect(ids(src)).toEqual([]);
  });

  it('keeps taint through concatenation', () => {
    expect(ids('local hp = UnitHealth("t")\nlocal s = hp .. "x"\nlocal n = #s\n')).toEqual(['WSL004@3']);
  });
});

describe('conditional secrecy', () => {
  const src = 'local cd = C_Spell.GetSpellCooldown(1)\nif cd.startTime > 0 then end\n';

  it('is off by default, because it fires on ~1 line per file across real addons', () => {
    expect(run(src).findings).toEqual([]);
  });

  it('reports at warning severity when opted in', () => {
    const f = run(src, { conditional: 'warn' }).findings;
    expect(f.map((x) => [x.ruleId, x.severity])).toEqual([['WSL002', 'warning']]);
  });

  it('can be raised to error', () => {
    const f = run(src, { conditional: 'error' }).findings;
    expect(f.map((x) => [x.ruleId, x.severity])).toEqual([['WSL002', 'error']]);
  });

  it('can be switched off entirely', () => {
    expect(run(src, { conditional: 'off' }).findings).toEqual([]);
  });

  it('respects NeverSecret fields', () => {
    expect(ids('local cd = C_Spell.GetSpellCooldown(1)\nif cd.isEnabled then end\n')).toEqual([]);
  });

  it('WSL010 fires when nothing in scope guards a conditional value', () => {
    const src2 = 'local p = UnitPower("target")\nSomeExternalLib.Track(p)\n';
    const f = run(src2, { conditional: 'warn' }).findings;
    expect(f.map((x) => [x.ruleId, x.severity])).toEqual([['WSL010', 'warning']]);
  });

  it('WSL010 stays quiet once the file guards the value', () => {
    const src2 = 'local p = UnitPower("target")\nif canaccessvalue(p) then SomeExternalLib.Track(p) end\n';
    expect(ids(src2)).toEqual([]);
  });
});

describe('rule filtering and failure handling', () => {
  it('--disable silences a rule', () => {
    expect(ids('local hp = UnitHealth("t")\nlocal x = hp * 2\n', { disable: ['WSL001'] })).toEqual([]);
  });

  it('the rule table lists 23 rules', () => {
    expect(RULE_IDS).toHaveLength(23);
  });

  it('reports a parse error instead of throwing', () => {
    const { findings, parseError } = run('local x = UnitHealth("t"\nif x then\n');
    expect(findings).toEqual([]);
    expect(parseError).toMatchObject({ file: 'x.lua', line: 2 });
    expect(parseError!.message).toMatch(/expected/);
  });

  it('handles an empty file', () => {
    expect(run('')).toEqual({ findings: [], exports: [], parseError: null });
  });

  it('handles a file that is only comments', () => {
    expect(run('-- nothing here\n').findings).toEqual([]);
  });
});

describe('severity default', () => {
  it('SecretReturns findings are warnings by default and errors under --strict', () => {
    const src = 'local hp = UnitHealth("t")' + String.fromCharCode(10) + 'local x = hp / 2' + String.fromCharCode(10);
    expect(run(src).findings.map((f) => f.severity)).toEqual(['warning']);
    expect(run(src, { strict: true }).findings.map((f) => f.severity)).toEqual(['error']);
  });

  it('WSL008 stays an error either way, because registration failure is deterministic', () => {
    const src = 'f:RegisterEvent("COMBAT_LOG_EVENT")' + String.fromCharCode(10);
    expect(run(src).findings.map((f) => f.severity)).toEqual(['error']);
    expect(run(src, { strict: true }).findings.map((f) => f.severity)).toEqual(['error']);
  });

  it('a pcall wrapper keeps the success boolean clean and taints only the payload positions', () => {
    const src = [
      'local function ev()',
      '  local ok, data = pcall(C_CombatText.GetCurrentEventInfo)',
      '  if ok then return true, data end',
      '  return false',
      'end',
      'local ok, data = ev()',
      'if not ok then return end',
      'if #data > 0 then print("x") end',
      '',
    ].join('\n');
    // WSL004 on line 8 only: the boolean test of ok on line 7 must stay silent.
    expect(ids(src)).toEqual(['WSL004@8']);
  });

  it('tostring passes the secret marker through: comparing its output is WSL002', () => {
    // The ClearCombatText 0.3.4 crash: text ~= "" errored in game because
    // tostring(secret) still carries the marker.
    const src = 'local hp = UnitHealth("t")\nlocal text = tostring(hp)\nif text ~= "" then print("x") end\n';
    expect(ids(src)).toEqual(['WSL002@3']);
  });

  it('nil-checks on secrets stay unflagged: == nil and ~= nil are the documented pattern', () => {
    const src = 'local hp = UnitHealth("t")\nif hp ~= nil then print("x") end\nif hp == nil then return end\n';
    expect(ids(src)).toEqual([]);
  });

  it('SetText accepts secret-derived strings: display is a sanctioned sink', () => {
    const src = 'local hp = UnitHealth("t")\nfs:SetText(tostring(hp))\n';
    expect(ids(src)).toEqual([]);
  });
});
