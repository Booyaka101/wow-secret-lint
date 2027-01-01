// Widget typing across files: a frame one file creates is known to every file after it in
// .toc load order, through globals and through the addon's private table.

import { describe, it, expect, beforeAll } from 'vitest';
import { join } from 'node:path';
import { analyzeSource } from '../src/analyze.js';
import { loadSnapshot } from '../src/apidata.js';
import { lint } from '../src/index.js';
import type { ApiSnapshot, Finding } from '../src/types.js';
import { ROOT, runCli as run } from './helpers.js';

const ADDON = join('test', 'fixtures', 'cross-file');

let api: ApiSnapshot;
beforeAll(async () => {
  api = await loadSnapshot();
});

describe('exports', () => {
  it('exports globals, _G assignments and the private table, never plain locals', () => {
    const src =
      'local ADDON, ns = ...\n' +
      'ns.container = CreateFrame("AuraContainer")\n' +
      'MyGlobalButton = CreateFrame("AuraButton")\n' +
      '_G["ByString"] = CreateFrame("AuraButton")\n' +
      'local mine = CreateFrame("AuraButton")\n' +
      'local function f(param) param = CreateFrame("AuraButton") end\n';
    const { exports } = analyzeSource(src, 'x.lua', api);
    expect(new Map(exports)).toEqual(
      new Map([
        ['<ns>.container', 'AuraContainer'],
        ['MyGlobalButton', 'AuraButton'],
        ['ByString', 'AuraButton'],
      ])
    );
  });

  it('recognises both spellings of the private table', () => {
    for (const decl of ['local _, ns = ...', 'local ns = select(2, ...)']) {
      const { exports } = analyzeSource(`${decl}\nns.c = CreateFrame("AuraContainer")\n`, 'x.lua', api);
      expect(exports).toEqual([['<ns>.c', 'AuraContainer']]);
    }
  });

  it('exports nothing under --patch=12.0, where widget typing is off', () => {
    const { exports } = analyzeSource('Glob = CreateFrame("AuraButton")\n', 'x.lua', api, { patch: '12.0' });
    expect(exports).toEqual([]);
  });
});

describe('imports', () => {
  const imports: Array<[string, string]> = [
    ['<ns>.container', 'AuraContainer'],
    ['Glob', 'AuraButton'],
  ];

  it('binds <ns> to whatever this file calls the private table', () => {
    const src = 'local _, private = ...\nprivate.container:RegisterEvent("UNIT_AURA")\nGlob:SetScript("OnShow", nil)\n';
    const { findings } = analyzeSource(src, 'x.lua', api, { imports });
    expect(findings.map((f) => `${f.ruleId}@${f.line}`)).toEqual(['WSL017@2', 'WSL017@3']);
  });

  it('imports curve bindings across files and reports WSL006 on tainted method args', () => {
    const { exports } = analyzeSource('local _, ns = ...\nns.curve = C_CurveUtil.CreateColorCurve()\n', 'a.lua', api);
    expect(exports).toEqual([['<ns>.curve', 'LuaColorCurveObjectAPI']]);
    const src = 'local _, priv = ...\nlocal hp = UnitHealth("target")\npriv.curve:EvaluateUnpacked(hp)\n';
    const { findings } = analyzeSource(src, 'b.lua', api, { imports: exports, strict: true });
    expect(findings.map((f) => `${f.ruleId}@${f.line}`)).toEqual(['WSL006@3']);
  });

  it('ignores <ns> entries in a file with no private table, and lets a local shadow a global', () => {
    const src = 'local Glob = CreateFrame("Button")\nGlob:SetScript("OnShow", nil)\nlocal ns = {}\nns.container = {}\nns.container:RegisterEvent("X")\n';
    const { findings } = analyzeSource(src, 'x.lua', api, { imports });
    expect(findings).toEqual([]);
  });
});

describe('the cross-file fixture addon', () => {
  it('reports the uses in later files and nothing in earlier or shadowing ones', async () => {
    const result = await lint(ADDON, { cwd: ROOT });
    expect(result.findings.map((f) => `${f.file.split('/').pop()}:${f.line} ${f.ruleId}`)).toEqual([
      'Buttons.lua:3 WSL017', // ns.container created in Init.lua
      'Buttons.lua:4 WSL017', // global AuraButton created in Init.lua
      'Buttons.lua:5 WSL017', // AuraButton assigned through _G in Init.lua
      'Glow.lua:3 WSL019', // group registered in Buttons.lua, under another name for ns
      'Glow.lua:4 WSL020',
    ]);
  });

  it('is silent under --patch=12.1 for the 12.1.5 rules and under 12.0 for all of them', async () => {
    const r121 = await run(['--patch=12.1', '--format=json', ADDON]);
    expect((JSON.parse(r121.stdout) as { findings: Finding[] }).findings.map((f) => f.ruleId)).toEqual(['WSL017', 'WSL017', 'WSL017']);
    const r120 = await run(['--patch=12.0', ADDON]);
    expect(r120.stdout.trim()).toBe('0 errors, 0 warnings');
  });

  it('does not carry widgets between separate targets on one command line', async () => {
    const r = await run(['--format=json', join(ADDON, 'Init.lua'), join(ADDON, 'Buttons.lua')]);
    expect(JSON.parse(r.stdout).findings).toEqual([]);
  });
});
