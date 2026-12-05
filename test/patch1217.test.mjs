// The 12.1.7 rule surface: C_Intl secret allowlist vs blocked APIs, and WSL024 GUID realm/server parsing.

import { describe, it, expect, beforeAll } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeSource, lint } from '../src/index.mjs';
import { loadSnapshot } from '../src/apidata.mjs';
import {
  C_INTL_1217_SECRET_ALLOWED,
  DEFAULT_PATCH,
  PATCHES,
  RULES,
  guidMatchCapturesRealm,
  isPlayerOnlyUnitToken,
  patchAtLeast,
  patchForInterface,
} from '../src/rules.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const BIN = join(ROOT, 'bin', 'wow-secret-lint.mjs');

let api;
beforeAll(async () => {
  api = await loadSnapshot();
});

function run(args, cwd = ROOT) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('exit', (code) => resolve({ code, stdout, stderr }));
  });
}

function scan(source, options) {
  const { findings, parseError } = analyzeSource(source, 'x.lua', api, options);
  expect(parseError).toBeNull();
  return findings;
}

const ids = (source, options) => scan(source, options).map((f) => `${f.ruleId}@${f.line}`);

describe('12.1.7 patch helpers and rule table', () => {
  it('registers 12.1.7 as the latest default patch and maps 120107+', () => {
    expect(PATCHES).toEqual(['12.0', '12.1', '12.1.5', '12.1.7']);
    expect(DEFAULT_PATCH).toBe('12.1.7');
    expect(patchAtLeast('12.1.7', '12.1.7')).toBe(true);
    expect(patchAtLeast('12.1.7', '12.1.5')).toBe(true);
    expect(patchAtLeast('12.1.5', '12.1.7')).toBe(false);
    expect(patchForInterface(120107)).toBe('12.1.7');
    expect(patchForInterface(120106)).toBe('12.1.5');
  });

  it('defines WSL024 as a 12.1.7 warning and keeps the exact 7-method C_Intl allowlist', () => {
    expect(RULES.WSL024.severity).toBe('warning');
    expect(RULES.WSL024.patch).toBe('12.1.7');
    expect([...C_INTL_1217_SECRET_ALLOWED]).toEqual([
      'ToUpper',
      'ToLower',
      'ToTitle',
      'FoldCase',
      'Normalize',
      'FormatNumber',
      'Transliterate',
    ]);
  });
});

describe('12.1.7 C_Intl allowlist vs blocked calls', () => {
  const allowedCalls = [
    ['ToUpper', 'C_Intl.ToUpper(s)'],
    ['ToLower', 'C_Intl.ToLower(s)'],
    ['ToTitle', 'C_Intl.ToTitle(s)'],
    ['FoldCase', 'C_Intl.FoldCase(s)'],
    ['Normalize', 'C_Intl.Normalize(s, 0)'],
    ['FormatNumber', 'C_Intl.FormatNumber(n, 0)'],
    ['Transliterate', "C_Intl.Transliterate(s, 'Any-Latin')"],
  ];

  for (const [method, call] of allowedCalls) {
    it(`allows secret values on C_Intl.${method} under 12.1.7`, () => {
      const src = `local s = UnitSpellTargetName('target')\nlocal n = UnitHealth('target')\n${call}\n`;
      expect(scan(src, { strict: true, conditional: 'warn' })).toEqual([]);
    });
  }

  const blockedCalls = [
    ['CompareStrings (arg 1)', "C_Intl.CompareStrings(s, 'Boss')", 1, 23],
    ['CompareStrings (arg 2)', "C_Intl.CompareStrings('Boss', s)", 1, 31],
    ['IsNormalized', 'C_Intl.IsNormalized(s, 0)', 1, 21],
    ['GetDisplayName', 'C_Intl.GetDisplayName(s)', 1, 23],
    ['Length', 'C_Intl.Length(s)', 1, 15],
    ['FindBreaks', 'C_Intl.FindBreaks(s, 0)', 1, 19],
    ['FindStringMatches', "C_Intl.FindStringMatches(s, 'a', 0)", 1, 26],
    ['GetSortKey', 'C_Intl.GetSortKey(s, 0)', 1, 19],
    ['FormatCurrency', "C_Intl.FormatCurrency(n, 'USD')", 1, 23],
    ['FormatDate', "C_Intl.FormatDate(n, 0, '')", 1, 19],
    ['FormatDateTime', "C_Intl.FormatDateTime(n, 0, 0, '')", 1, 23],
    ['FormatTime', "C_Intl.FormatTime(n, 0, '')", 1, 19],
    ['GetCharacterProperties', 'C_Intl.GetCharacterProperties(s)', 1, 31],
    ['GetCurrencyFractionDigits', 'C_Intl.GetCurrencyFractionDigits(s)', 1, 34],
    ['GetCurrencyName', 'C_Intl.GetCurrencyName(s, 0)', 1, 24],
    ['ParseCurrency', 'C_Intl.ParseCurrency(s)', 1, 22],
    ['ParseNumber', 'C_Intl.ParseNumber(s, 0)', 1, 20],
    ['SelectPlural', 'C_Intl.SelectPlural(n, 0)', 1, 21],
    ['TransformLocale', 'C_Intl.TransformLocale(n)', 1, 24],
    ['CreateLocaleContext', 'C_Intl.CreateLocaleContext(s)', 1, 28],
  ];

  for (const [label, call, lineOffset, col] of blockedCalls) {
    it(`flags WSL006 on ${label} under 12.1.7 and stays clean on 12.1.5 (except CreateLocaleContext)`, () => {
      const src = `local s = UnitSpellTargetName('target')\nlocal n = UnitHealth('target')\n${call}\n`;
      const f1217 = scan(src);
      expect(f1217.map((f) => `${f.ruleId}@${f.line + 0}:${f.column}`)).toEqual([`WSL006@${2 + lineOffset}:${col}`]);
      if (!label.startsWith('CreateLocaleContext')) {
        expect(f1217[0].message).toContain('where Patch 12.1.7 removed secret-value support');
        expect(scan(src, { patch: '12.1.5' })).toEqual([]);
      } else {
        expect(ids(src, { patch: '12.1.5' })).toEqual(['WSL006@3']);
      }
    });
  }

  it('flags UnitName("target") -> C_Intl.CompareStrings under --conditional=warn while keeping ToUpper clean', () => {
    const src = "local name = UnitName('target')\nC_Intl.CompareStrings(name, 'Boss')\nC_Intl.ToUpper(name)\n";
    expect(ids(src, { conditional: 'warn' })).toEqual(['WSL006@2']);
    expect(ids(src, { patch: '12.1.5', conditional: 'warn' })).toEqual([]);
  });

  it('catches blocked C_Intl calls under 12.1.7 even against an older 12.1.5 snapshot', () => {
    const staleApi = structuredClone(api);
    staleApi.patch = '12.1.5';
    staleApi.functions['C_Intl.CompareStrings'].secretArguments = 'AllowedWhenTainted';
    const src = "local name = UnitSpellTargetName('target')\nC_Intl.CompareStrings(name, 'Boss')\nC_Intl.ToUpper(name)\n";
    const { findings } = analyzeSource(src, 'x.lua', staleApi, { patch: '12.1.7' });
    expect(findings.map((f) => `${f.ruleId}@${f.line}`)).toEqual(['WSL006@2']);
    expect(analyzeSource(src, 'x.lua', staleApi, { patch: '12.1.5' }).findings).toEqual([]);
  });

  it('handles guards, scrubbers, container-tainted tables, WSL022, and local shadowing cleanly', () => {
    expect(ids("local name = UnitSpellTargetName('target')\nif not issecretvalue(name) then C_Intl.CompareStrings(name, 'Boss') end\n")).toEqual([]);
    expect(ids("local name = scrubsecretvalues(UnitSpellTargetName('target'))\nC_Intl.CompareStrings(name, 'Boss')\n")).toEqual([]);
    expect(ids("local cd = C_Spell.GetSpellCooldown(1)\nC_Intl.CompareStrings(cd, 'Boss')\n", { conditional: 'warn' })).toEqual([]);
    expect(ids("local cd = C_Spell.GetSpellCooldown(1)\nC_Intl.CompareStrings(cd.startTime, 'Boss')\n", { conditional: 'warn' })).toEqual(['WSL006@2']);
    const translit = scan("local name = UnitSpellTargetName('target')\nC_Intl.Transliterate(name, 'Any-Null')\n", { strict: true });
    expect(translit.map((f) => `${f.ruleId}:${f.severity}`)).toEqual(['WSL022:warning']);
    expect(ids("local function CompareStrings(a, b) return a, b end\nlocal name = UnitSpellTargetName('target')\nCompareStrings(name, 'Boss')\n")).toEqual([]);
    expect(ids("local function CompareStrings(a, b) return a == b end\nlocal name = UnitSpellTargetName('target')\nCompareStrings(name, 'Boss')\n")).toEqual(['WSL002@1']);
    expect(ids("local _, classFile = UnitClass('target')\nC_Intl.CompareStrings(classFile, 'MAGE')\n")).toEqual(['WSL006@2']);
  });
});

describe('WSL024 GUID realm/server ID parsing', () => {
  it('flags the worked example strsplit on UnitGUID("target") as a 12.1.7 warning', () => {
    const src = "local _, _, _, realmId = strsplit('-', UnitGUID('target'))\n";
    const findings = scan(src, { strict: true });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ ruleId: 'WSL024', line: 1, severity: 'warning' });
    expect(findings[0].message).toContain("UnitGUID('target')");
    expect(findings[0].message).toContain('strsplit()');
  });

  it('tracks UnitGUID through locals, aliases, reassignments, and table fields', () => {
    expect(ids("local g = UnitGUID('mouseover')\nlocal a = g\nlocal _, _, serverId = strsplit('-', a)\n")).toEqual(['WSL024@3']);
    expect(ids("local t = {}\nt.guid = UnitGUID('focus')\nlocal _, realm = string.split('-', t.guid)\n")).toEqual(['WSL024@3']);
    expect(ids("local g = UnitGUID('target')\ng = UnitGUID('player')\nlocal _, _, serverId = strsplit('-', g)\n")).toEqual([]);
    const shadowed = [
      "local g = UnitGUID('target')",
      'do',
      "  local g = UnitGUID('player')",
      "  local _, realm = strsplit('-', g)",
      'end',
      "local _, _, serverId = strsplit('-', g)",
      '',
    ].join('\n');
    expect(ids(shadowed)).toEqual(['WSL024@6']);
  });

  it('exempts player, party, and raid tokens and flags creature/pet/vehicle/dynamic tokens', () => {
    for (const token of ['player', 'party', 'party1', 'party4', 'raid', 'raid1', 'raid40']) {
      expect(isPlayerOnlyUnitToken(token), token).toBe(true);
      expect(ids(`local _, _, realm = strsplit('-', UnitGUID('${token}'))\n`), token).toEqual([]);
    }
    expect(ids("local P = 'player'\nlocal _, realm = strsplit('-', UnitGUID(P))\n")).toEqual([]);
    expect(ids("for i = 1, 4 do\n  local _, realm = strsplit('-', UnitGUID('party' .. i))\nend\n")).toEqual([]);

    for (const token of ['target', 'focus', 'mouseover', 'pet', 'vehicle', 'partypet1', 'raidpet1', 'party1target', 'playertarget', 'nameplate1', 'boss1']) {
      expect(isPlayerOnlyUnitToken(token), token).toBe(false);
      expect(ids(`local _, _, realm = strsplit('-', UnitGUID('${token}'))\n`), token).toEqual(['WSL024@1']);
    }
    expect(ids("local function f(unit)\n  local _, _, realm = strsplit('-', UnitGUID(unit))\nend\n")).toEqual(['WSL024@2']);
  });

  it('avoids false positives on unitType-only and npcID-only splits while catching realm/server/spawn selects', () => {
    expect(ids("local unitType = strsplit('-', UnitGUID('target'))\n")).toEqual([]);
    expect(ids("local _, _, _, _, _, npcId = strsplit('-', UnitGUID('target'))\n")).toEqual([]);
    expect(ids("local npcId = select(6, strsplit('-', UnitGUID('target')))\n")).toEqual([]);
    expect(ids("local serverId = select(3, strsplit('-', UnitGUID('target')))\n")).toEqual(['WSL024@1']);
    expect(ids("local spawnId = select(7, strsplit('-', UnitGUID('target')))\n")).toEqual(['WSL024@1']);
  });

  it('judges select(k, ...) by the fields the caller keeps, and ignores select("#", ...)', () => {
    // select(6, ...) hands back fields 6 and 7, so a second target reads the spawn ID.
    expect(ids("local npc, spawn = select(6, strsplit('-', UnitGUID('target')))\n")).toEqual(['WSL024@1']);
    expect(ids("print(select(3, strsplit('-', UnitGUID('target'))))\n")).toEqual(['WSL024@1']);
    expect(ids("local n = select('#', strsplit('-', UnitGUID('target')))\n")).toEqual([]);
  });

  // The three NPC-ID idioms the 12-addon corpus actually ships. Every one of them was a false
  // positive in the first draft of WSL024.
  it('stays quiet on the NPC-ID idioms real addons ship', () => {
    const kkthnx = [
      'local function GetNPCID(unit)',
      '\tlocal guid = unit and UnitGUID(unit)',
      '\tif not guid or IsSecret(guid) then return end',
      '\treturn tonumber((select(6, strsplit("-", guid))))',
      'end',
      '',
    ].join('\n');
    expect(ids(kkthnx)).toEqual([]);
    const spartan = [
      'frame.unitGUID = UnitGUID(unit)',
      'local success, result = pcall(function()',
      "  return select(6, strsplit('-', frame.unitGUID))",
      'end)',
      '',
    ].join('\n');
    expect(ids(spartan)).toEqual([]);
    const details = [
      'local guid = UnitGUID("pet")',
      'local split = {strsplit("-", guid)}',
      'local npcId = tonumber(split[6])',
      '',
    ].join('\n');
    expect(ids(details)).toEqual([]);
  });

  it('reports the read, not the capture, when a split GUID is kept in a table', () => {
    const src = "local split = {strsplit('-', UnitGUID('target'))}\nlocal npc = split[6]\nlocal server = split[3]\nlocal n = #split\n";
    expect(ids(src)).toEqual(['WSL024@3']);
    expect(ids("local t = {}\nt.parts = {strsplit('-', UnitGUID('focus'))}\nprint(t.parts[7])\n")).toEqual(['WSL024@3']);
    expect(ids("local split = {strsplit('-', UnitGUID('player'))}\nprint(split[2])\n")).toEqual([]);
    expect(ids("local split = {strsplit('-', UnitGUID('target'))}\nsplit = {}\nprint(split[3])\n")).toEqual([]);
  });

  it('lets a parameter or loop variable that shadows a GUID local hide it', () => {
    const param = "local g = UnitGUID('target')\nlocal function f(g)\n  local _, _, s = strsplit('-', g)\nend\n";
    expect(ids(param)).toEqual([]);
    const loop = "local g = UnitGUID('target')\nfor _, g in ipairs(list) do\n  local _, _, s = strsplit('-', g)\nend\n";
    expect(ids(loop)).toEqual([]);
    const reassignedInBlock = "local g = UnitGUID('target')\ndo\n  g = UnitGUID('player')\nend\nlocal _, _, s = strsplit('-', g)\n";
    expect(ids(reassignedInBlock)).toEqual([]);
  });

  it('detects string.match, strmatch, and guid:match capturing realm/server fields and ignores unitType/npcID patterns', () => {
    expect(guidMatchCapturesRealm('^[^%-]+%-([^%-]+)')).toBe(true);
    expect(guidMatchCapturesRealm('^(%a+)%-(%d+)%-(%d+)')).toBe(true);
    expect(guidMatchCapturesRealm('^Player%-')).toBe(false);
    expect(guidMatchCapturesRealm('^(%a+)%-')).toBe(false);
    expect(guidMatchCapturesRealm('Creature%-%d+%-%d+%-%d+%-%d+%-(%d+)')).toBe(false);

    const flagging = [
      "local g = UnitGUID('target')\nlocal r = g:match('^[^%-]+%-([^%-]+)')\n",
      "local g = UnitGUID('target')\nlocal a, b, c = string.match(g, '^(%a+)%-(%d+)%-(%d+)')\n",
      "local g = UnitGUID('target')\nlocal s = strmatch(g, 'Creature%-0%-(%d+)')\n",
      "local g = UnitGUID('target')\nlocal a, b = g:match '^([^%-]+)%-([^%-]+)'\n",
      "local g = UnitGUID('target')\nlocal a, b = g:match('([^-]+)-([^-]+)')\n",
      "local r = UnitGUID('target'):match('^%a+%-%d+%-(%d+)')\n",
    ];
    for (const src of flagging) {
      expect(ids(src), src).toHaveLength(1);
      expect(ids(src)[0].startsWith('WSL024@'), src).toBe(true);
    }

    const safe = [
      "local g = UnitGUID('target')\nif g:match('^Player%-') then end\n",
      "local g = UnitGUID('target')\nlocal kind = g:match('^(%a+)%-')\n",
      "local g = UnitGUID('target')\nlocal npcId = g:match('Creature%-%d+%-%d+%-%d+%-%d+%-(%d+)')\n",
      "local g = UnitGUID('target')\nlocal _, _, _, _, _, npcId = g:match('([^%-]+)%-([^%-]+)%-([^%-]+)%-([^%-]+)%-([^%-]+)%-([^%-]+)')\n",
    ];
    for (const src of safe) {
      expect(ids(src), src).toEqual([]);
    }
  });

  it('fires even inside issecretvalue guards, respects --patch and --disable, and stays intact on Forever', async () => {
    const guarded = "local g = UnitGUID('target')\nif not issecretvalue(g) then\n  local _, _, r = strsplit('-', g)\nend\n";
    expect(ids(guarded)).toEqual(['WSL024@3']);
    expect(ids(guarded, { disable: ['WSL024'] })).toEqual([]);
    for (const patch of ['12.0', '12.1', '12.1.5']) {
      expect(ids(guarded, { patch })).toEqual([]);
    }

    const dir = await mkdtemp(join(tmpdir(), 'wsl-forever-guid-'));
    try {
      await writeFile(join(dir, 'Forever.toc'), '## Interface: 16001\nMain.lua\n');
      await writeFile(join(dir, 'Main.lua'), "local _, _, _, realmId = strsplit('-', UnitGUID('target'))\n");
      const res = await lint(dir, { cwd: dir });
      expect(res.flavour).toBe('forever');
      expect(res.findings.map((f) => `${f.ruleId}@${f.line}`)).toEqual(['WSL024@1']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('12.1.7 worked-example CLI and 12.1.5 regression', () => {
  const ADDON = join('test', 'fixtures', 'worked-example-1217');

  it('reports WSL006 and WSL024 under default 12.1.7 and --patch=auto, and stays clean under 12.1.5', async () => {
    const r = await run([ADDON]);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.stdout).toContain('WSL006');
    expect(r.stdout).toContain('WSL024');
    expect(r.stdout.trim().endsWith('0 errors, 2 warnings')).toBe(true);

    const auto = await run(['--patch=auto', '--format=json', ADDON]);
    const parsed = JSON.parse(auto.stdout);
    expect(parsed.patch).toBe('12.1.7');
    expect(parsed.findings.map((f) => `${f.file.split('/').pop()}:${f.ruleId}`)).toEqual([
      'Guid.lua:WSL024',
      'Intl.lua:WSL006',
    ]);

    const old = await run(['--patch=12.1.5', ADDON]);
    expect(old.code).toBe(0);
    expect(old.stdout.trim()).toBe('0 errors, 0 warnings');
  });
});
