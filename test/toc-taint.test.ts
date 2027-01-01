// 2-pass .toc-ordered cross-file taint & effect summary tests.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lint, joinTaint, taintRank, solveSummaries } from '../src/index.js';
import type { SolvableSummary } from '../src/summaries.js';

let dir = '';
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'wsl-toc-taint-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function writeAddon(tocName: string, files: Record<string, string>): Promise<void> {
  const names = Object.keys(files);
  const toc = `## Interface: 120107\n## Title: CrossTaintTest\n\n${names.join('\n')}\n`;
  await writeFile(join(dir, tocName), toc, 'utf8');
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(dir, name), content, 'utf8');
  }
}

describe('bounded taint lattice', () => {
  it('ranks none < conditional < secret and joins monotonically', () => {
    const cond = { kind: 'conditional' as const, origin: 'UnitPower', conditions: ['SecretWhenUnitPowerRestricted'] };
    const cond2 = { kind: 'conditional' as const, origin: 'UnitPower', conditions: ['SecretInArena'] };
    const sec = { kind: 'secret' as const, origin: 'UnitHealth', type: 'number' };

    expect(taintRank(null)).toBe(0);
    expect(taintRank(cond)).toBe(1);
    expect(taintRank(sec)).toBe(2);

    expect(joinTaint(null, cond)?.kind).toBe('conditional');
    expect(joinTaint(cond, sec)?.kind).toBe('secret');
    expect(joinTaint(sec, cond)?.kind).toBe('secret');
    expect(joinTaint(cond, cond2)?.conditions).toEqual(['SecretInArena', 'SecretWhenUnitPowerRestricted']);
  });

  it('converges even on mutually recursive function summary cycles', () => {
    const fns = new Map<string, SolvableSummary>([
      [
        '<ns>.A',
        {
          name: '<ns>.A',
          method: false,
          secretReturns: [],
          paramToReturn: [],
          paramEffects: [{ guarded: false, sinks: [], escapes: false }],
          fieldReturnEdges: [],
          returnEdges: [{ retIndex: 0, callee: '<ns>.B', calleeRetIndex: 0, callIsMethod: false, argParamMap: [{ argIndex: 0, callerParam: 0 }] }],
          callEdges: [{ callee: '<ns>.B', callIsMethod: false, argParamMap: [{ argIndex: 0, callerParam: 0 }] }],
        },
      ],
      [
        '<ns>.B',
        {
          name: '<ns>.B',
          method: false,
          secretReturns: [{ kind: 'secret', origin: 'UnitHealth', type: 'number', conditions: null, structure: null, container: false, category: null, empirical: null, label: null, bindingId: null }],
          paramToReturn: [[0]],
          paramEffects: [{ guarded: false, sinks: [{ ruleId: 'WSL001', op: 'arithmetic', file: 'B.lua', line: 2 }], escapes: false }],
          fieldReturnEdges: [],
          returnEdges: [{ retIndex: 0, callee: '<ns>.A', calleeRetIndex: 0, callIsMethod: false, argParamMap: [{ argIndex: 0, callerParam: 0 }] }],
          callEdges: [{ callee: '<ns>.A', callIsMethod: false, argParamMap: [{ argIndex: 0, callerParam: 0 }] }],
        },
      ],
    ]);

    const { converged, iterations } = solveSummaries(fns);
    expect(converged).toBe(true);
    expect(iterations).toBeLessThanOrEqual(4);
    expect(fns.get('<ns>.A')?.secretReturns[0]?.origin).toBe('UnitHealth');
    expect(fns.get('<ns>.A')?.paramToReturn[0]).toEqual([0]);
    expect(fns.get('<ns>.A')?.paramEffects[0]?.sinks[0]?.ruleId).toBe('WSL001');
  });
});

describe('2-pass .toc cross-file taint propagation', () => {
  it('propagates top-level ns, global, and _G secret fields in .toc order while respecting early/shadow isolation', async () => {
    await writeAddon('Fields.toc', {
      'Early.lua': [
        'local _, ns = ...',
        'local x = ns.lateHP + 1',
      ].join('\n'),
      'Init.lua': [
        'local _, ns = ...',
        'ns.hp = UnitHealth("target")',
        'GlobalHP = UnitHealth("target")',
        '_G["GTableHP"] = UnitHealth("target")',
      ].join('\n'),
      'Consume.lua': [
        'local _, priv = ...',
        'local a = priv.hp + 1',
        'local b = GlobalHP + 2',
        'local c = GTableHP + 3',
      ].join('\n'),
      'Late.lua': [
        'local _, ns = ...',
        'ns.lateHP = UnitHealth("target")',
      ].join('\n'),
      'Shadow.lua': [
        'local ns = {}',
        'ns.hp = 10',
        'local ok = ns.hp + 1',
        'local GlobalHP = 20',
        'local ok2 = GlobalHP + 1',
      ].join('\n'),
    });

    const result = await lint(dir, { cwd: dir });
    expect(result.findings.map((f) => `${f.file}:${f.line} ${f.ruleId}`)).toEqual([
      'Consume.lua:2 WSL001',
      'Consume.lua:3 WSL001',
      'Consume.lua:4 WSL001',
    ]);
  });

  it('propagates runtime fields written in a later event handler back to an earlier file function body', async () => {
    await writeAddon('Runtime.toc', {
      'UI.lua': [
        'local _, ns = ...',
        'function ns.Draw()',
        '  local pct = ns.cachedHP / 100',
        '  return pct',
        'end',
      ].join('\n'),
      'Events.lua': [
        'local _, ns = ...',
        'local f = CreateFrame("Frame")',
        'f:SetScript("OnEvent", function()',
        '  ns.cachedHP = UnitHealth("target")',
        'end)',
      ].join('\n'),
    });

    const result = await lint(dir, { cwd: dir });
    expect(result.findings.map((f) => `${f.file}:${f.line} ${f.ruleId}`)).toEqual(['UI.lua:3 WSL001']);
  });

  it('propagates return taint from cross-file helper functions (dot, colon, assigned, and multi-hop chain)', async () => {
    await writeAddon('Returns.toc', {
      'Caller.lua': [
        'local _, ns = ...',
        'local f = CreateFrame("Frame")',
        'f:SetScript("OnEvent", function()',
        '  local a = ns.GetHP() + 1',
        '  local b = ns:GetMethodHP() + 1',
        '  local c = ns.AssignedHP() + 1',
        '  local d = ns.HopOne() + 1',
        'end)',
      ].join('\n'),
      'Mid.lua': [
        'local _, ns = ...',
        'function ns.HopOne()',
        '  return ns.HopTwo()',
        'end',
      ].join('\n'),
      'Leaf.lua': [
        'local _, priv = ...',
        'function priv.GetHP() return UnitHealth("target") end',
        'function priv:GetMethodHP() return UnitHealth("target") end',
        'priv.AssignedHP = function() return UnitGetTotalAbsorbs("target") end',
        'function priv.HopTwo() return UnitHealth("target") end',
      ].join('\n'),
    });

    const result = await lint(dir, { cwd: dir });
    expect(result.findings.map((f) => `${f.file}:${f.line} ${f.ruleId}`)).toEqual([
      'Caller.lua:4 WSL001',
      'Caller.lua:5 WSL001',
      'Caller.lua:6 WSL001',
      'Caller.lua:7 WSL001',
    ]);
  });

  it('propagates parametric return flow and cross-file parameter sink effects (and respects guards)', async () => {
    await writeAddon('Effects.toc', {
      'Core.lua': [
        'local _, ns = ...',
        'local f = CreateFrame("Frame")',
        'f:SetScript("OnEvent", function()',
        '  local hp = UnitHealth("target")',
        '  ns.CheckThreshold(hp)',
        '  ns:MethodCheck(hp)',
        '  ns.MethodCheck(ns, hp)',
        '  ns.SafeCheck(hp)',
        '  local fmt = ns.FormatPct(hp)',
        '  if fmt == "50%" then print("half") end',
        'end)',
      ].join('\n'),
      'Util.lua': [
        'local _, ns = ...',
        'function ns.CheckThreshold(val)',
        '  if val < 20 then return true end',
        'end',
        'function ns:MethodCheck(val)',
        '  return val + 1',
        'end',
        'function ns.SafeCheck(val)',
        '  if issecretvalue(val) then return false end',
        '  return val < 20',
        'end',
        'function ns.FormatPct(val)',
        '  return val .. "%"',
        'end',
      ].join('\n'),
    });

    const result = await lint(dir, { cwd: dir });
    expect(result.findings.map((f) => `${f.file}:${f.line} ${f.ruleId}`)).toEqual([
      'Core.lua:5 WSL002',
      'Core.lua:6 WSL001',
      'Core.lua:7 WSL001',
      'Core.lua:10 WSL002',
    ]);
    expect(result.findings[0].message).toContain('Util.lua:3');
  });

  it('does not leak synthetic parameter probe taint into outer file-local upvalues', async () => {
    await writeAddon('UpvalueIsolation.toc', {
      'State.lua': [
        'local _, ns = ...',
        'local lastValue = 0',
        'function ns.SetLast(x)',
        '  lastValue = x',
        'end',
        'function ns.GetLast()',
        '  return lastValue',
        'end',
      ].join('\n'),
      'Main.lua': [
        'local _, ns = ...',
        'ns.SetLast(42)',
        'local n = ns.GetLast() + 1',
      ].join('\n'),
    });

    const result = await lint(dir, { cwd: dir });
    expect(result.findings).toEqual([]);
  });
});
