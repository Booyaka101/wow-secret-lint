import { describe, it, expect, beforeAll } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  analyzeSource,
  autofix,
  autofixSource,
  buildUnifiedDiff,
  createSimVerifier,
  loadSnapshot,
} from '../src/index.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const BIN = join(ROOT, 'bin', 'wow-secret-lint.mjs');

function runCli(args, cwd = ROOT) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('exit', (code) => resolve({ code, stdout, stderr }));
  });
}

let api;
beforeAll(async () => {
  api = await loadSnapshot();
});

describe('autofixSource: issecretvalue() guard synthesis', () => {
  it('hoists LocalStatement declarations to preserve outer scope and clears WSL001 + WSL002', async () => {
    const src = [
      'local hp = UnitHealth("target")',
      'local max = UnitHealthMax("target")',
      'local pct = hp / max * 100',
      'if hp < max then frame:Show() end',
      'print(pct)',
      '',
    ].join('\n');

    const res = await autofixSource(src, 'UnitFrame.lua', api, { strict: true });
    expect(res.changed).toBe(true);
    expect(res.beforeCount).toBe(2);
    expect(res.afterCount).toBe(0);
    expect(res.rejected).toHaveLength(0);
    expect(res.applied.map((a) => a.strategy)).toEqual(['issecretvalue-guard', 'issecretvalue-guard']);
    expect(res.patchedSource).toContain('local pct\n');
    expect(res.patchedSource).toContain('if not issecretvalue(hp) then\n  pct = hp / max * 100\nend');
    expect(res.patchedSource).toContain('if not issecretvalue(hp) and hp < max then frame:Show() end');

    const check = analyzeSource(res.patchedSource, 'UnitFrame.lua', api, { strict: true });
    expect(check.parseError).toBeNull();
    expect(check.findings).toHaveLength(0);
  });

  it('guards multiple tainted variables in a single statement under --conditional=warn', async () => {
    const src = [
      'local hp = UnitHealth("target")',
      'local max = UnitHealthMax("target")',
      'local pct = hp / max',
      '',
    ].join('\n');

    const res = await autofixSource(src, 'Cond.lua', api, { strict: true, conditional: 'warn' });
    expect(res.afterCount).toBe(0);
    expect(res.patchedSource).toContain('if not issecretvalue(hp) and not issecretvalue(max) then');
    const check = analyzeSource(res.patchedSource, 'Cond.lua', api, { strict: true, conditional: 'warn' });
    expect(check.findings).toHaveLength(0);
  });

  it('adds early-exit guard before ReturnStatement', async () => {
    const src = [
      'local function ratio()',
      '  local hp = UnitHealth("target")',
      '  return hp / 100',
      'end',
      '',
    ].join('\n');

    const res = await autofixSource(src, 'Ratio.lua', api, { strict: true });
    expect(res.changed).toBe(true);
    expect(res.afterCount).toBe(0);
    expect(res.patchedSource).toContain('  if issecretvalue(hp) then return nil end\n  return hp / 100');
  });

  it('guards WSL012 aura vector length/indexing and WSL013 unit identity findings', async () => {
    const src = [
      'local auras = C_UnitAuras.GetUnitAuras("target")',
      'for i = 1, #auras do',
      '  print(auras[i].name)',
      'end',
      'local _, cls = UnitClass("target")',
      'if cls == "MAGE" then print("mage") end',
      '',
    ].join('\n');

    const res = await autofixSource(src, 'Patch121.lua', api, { patch: '12.1.7' });
    expect(res.changed).toBe(true);
    expect(res.afterCount).toBe(0);
    expect(res.patchedSource).toContain('if not issecretvalue(auras) then');
    expect(res.patchedSource).toContain('if not issecretvalue(cls) and cls == "MAGE" then');
  });

  it('guards WSL006 restricted C_Intl call in 12.1.7 and preserves CRLF line endings', async () => {
    const src = [
      'local name = UnitSpellTargetName("target")',
      'local cmp = C_Intl.CompareStrings(name, "Boss")',
      '',
    ].join('\r\n');

    const res = await autofixSource(src, 'Intl.lua', api, { patch: '12.1.7', strict: true });
    expect(res.changed).toBe(true);
    expect(res.afterCount).toBe(0);
    expect(res.patchedSource).toContain('\r\n');
    expect(res.patchedSource).not.toMatch(/(?<!\r)\n/);
  });

  it('parenthesizes OR conditions when prepending issecretvalue guard', async () => {
    const src = [
      'local inRange = UnitInRange("target")',
      'if inRange or forceShow then',
      '  frame:Show()',
      'end',
      '',
    ].join('\n');

    const res = await autofixSource(src, 'OrCond.lua', api, { strict: true });
    expect(res.changed).toBe(true);
    expect(res.afterCount).toBe(0);
    expect(res.patchedSource).toContain('if not issecretvalue(inRange) and (inRange or forceShow) then');
  });
});

describe('autofixSource: C_CurveUtil zero-branch rewrites', () => {
  it('rewrites secret boolean color if/else to C_CurveUtil.EvaluateColorFromBoolean', async () => {
    const src = [
      'local inRange = UnitInRange("target")',
      'if inRange then',
      '  frame.icon:SetVertexColor(1, 1, 1)',
      'else',
      '  frame.icon:SetVertexColor(0.5, 0.5, 0.5, 0.8)',
      'end',
      '',
    ].join('\n');

    const res = await autofixSource(src, 'Range.lua', api, { strict: true });
    expect(res.changed).toBe(true);
    expect(res.afterCount).toBe(0);
    expect(res.applied).toHaveLength(1);
    expect(res.applied[0].strategy).toBe('curve-util-boolean-color');
    expect(res.patchedSource).toContain(
      'C_CurveUtil.EvaluateColorFromBoolean(inRange, CreateColor(1, 1, 1, 1), CreateColor(0.5, 0.5, 0.5, 0.8))'
    );
    expect(res.patchedSource).toContain('frame.icon:SetVertexColor(__wsl_color:GetRGBA())');
  });

  it('swaps colors on negated boolean condition (if not inRange)', async () => {
    const src = [
      'local inRange = UnitInRange("target")',
      'if not inRange then',
      '  label:SetTextColor(1, 0, 0, 1)',
      'else',
      '  label:SetTextColor(0, 1, 0, 1)',
      'end',
      '',
    ].join('\n');

    const res = await autofixSource(src, 'NegRange.lua', api, { strict: true });
    expect(res.afterCount).toBe(0);
    expect(res.applied[0].strategy).toBe('curve-util-boolean-color');
    expect(res.patchedSource).toContain(
      'C_CurveUtil.EvaluateColorFromBoolean(inRange, CreateColor(0, 1, 0, 1), CreateColor(1, 0, 0, 1))'
    );
  });

  it('rewrites secret boolean SetAlpha if/else to C_CurveUtil.EvaluateColorValueFromBoolean', async () => {
    const src = [
      'local inRange = UnitInRange("target")',
      'if inRange == false then',
      '  frame:SetAlpha(0.35)',
      'else',
      '  frame:SetAlpha(1)',
      'end',
      '',
    ].join('\n');

    const res = await autofixSource(src, 'Alpha.lua', api, { strict: true });
    expect(res.afterCount).toBe(0);
    expect(res.applied[0].strategy).toBe('curve-util-boolean-alpha');
    expect(res.patchedSource).toContain('frame:SetAlpha(C_CurveUtil.EvaluateColorValueFromBoolean(inRange, 1, 0.35))');
  });

  it('rewrites ascending threshold color ladder to C_CurveUtil.CreateColorCurve()', async () => {
    const src = [
      'local hp = UnitHealth("target")',
      'if hp < 20 then',
      '  bar:SetStatusBarColor(1, 0, 0)',
      'elseif hp < 50 then',
      '  bar:SetStatusBarColor(1, 1, 0)',
      'else',
      '  bar:SetStatusBarColor(0, 1, 0)',
      'end',
      '',
    ].join('\n');

    const res = await autofixSource(src, 'HealthBar.lua', api, { strict: true });
    expect(res.afterCount).toBe(0);
    expect(res.applied[0].strategy).toBe('curve-util-color-curve');
    expect(res.patchedSource).toContain('C_CurveUtil.CreateColorCurve()');
    expect(res.patchedSource).toContain('__wsl_curve:SetType(Enum.LuaCurveType.Step)');
    expect(res.patchedSource).toContain('__wsl_curve:AddPoint(0, CreateColor(1, 0, 0, 1))');
    expect(res.patchedSource).toContain('__wsl_curve:AddPoint(20, CreateColor(1, 1, 0, 1))');
    expect(res.patchedSource).toContain('__wsl_curve:AddPoint(50, CreateColor(0, 1, 0, 1))');
    expect(res.patchedSource).toContain('bar:SetStatusBarColor(__wsl_curve:EvaluateUnpacked(hp))');
  });

  it('rewrites descending >= threshold ladder into ascending curve points', async () => {
    const src = [
      'local hp = UnitHealth("target")',
      'if hp >= 50 then',
      '  bar:SetStatusBarColor(0, 1, 0)',
      'elseif hp >= 20 then',
      '  bar:SetStatusBarColor(1, 1, 0)',
      'else',
      '  bar:SetStatusBarColor(1, 0, 0)',
      'end',
      '',
    ].join('\n');

    const res = await autofixSource(src, 'DescBar.lua', api, { strict: true });
    expect(res.afterCount).toBe(0);
    expect(res.applied[0].strategy).toBe('curve-util-color-curve');
    expect(res.patchedSource).toContain('__wsl_curve:AddPoint(0, CreateColor(1, 0, 0, 1))');
    expect(res.patchedSource).toContain('__wsl_curve:AddPoint(20, CreateColor(1, 1, 0, 1))');
    expect(res.patchedSource).toContain('__wsl_curve:AddPoint(50, CreateColor(0, 1, 0, 1))');
  });
});

describe('autofixSource: closed-loop verification guardrails', () => {
  const sample = 'local hp = UnitHealth("target")\nif hp > 0 then print("ok") end\n';

  it('rejects a patch that breaks Lua syntax and leaves source unchanged', async () => {
    const res = await autofixSource(sample, 'Broken.lua', api, {
      strict: true,
      synthesizer: ({ stmtInfo }) => ({
        start: stmtInfo.stmt.range[0],
        end: stmtInfo.stmt.range[1],
        replacement: 'if not issecretvalue(hp) then broken syntax (((',
        strategy: 'injected-broken',
        summary: 'intentionally invalid Lua',
      }),
    });
    expect(res.changed).toBe(false);
    expect(res.patchedSource).toBe(sample);
    expect(res.applied).toHaveLength(0);
    expect(res.rejected).toHaveLength(1);
    expect(res.rejected[0].reason).toBe('syntax-error');
  });

  it('rejects a patch that does not clear the target finding', async () => {
    const res = await autofixSource(sample, 'NoOp.lua', api, {
      strict: true,
      synthesizer: ({ stmtInfo, source }) => ({
        start: stmtInfo.stmt.range[0],
        end: stmtInfo.stmt.range[1],
        replacement: '-- comment\n' + source.slice(stmtInfo.stmt.range[0], stmtInfo.stmt.range[1]),
        strategy: 'injected-noop',
        summary: 'no-op comment',
      }),
    });
    expect(res.changed).toBe(false);
    expect(res.patchedSource).toBe(sample);
    expect(res.rejected).toHaveLength(1);
    expect(res.rejected[0].reason).toBe('finding-not-cleared');
  });

  it('rejects a patch that introduces a new finding while clearing the original', async () => {
    const res = await autofixSource(sample, 'Regress.lua', api, {
      strict: true,
      synthesizer: ({ stmtInfo }) => ({
        start: stmtInfo.stmt.range[0],
        end: stmtInfo.stmt.range[1],
        replacement: 'frame:RegisterEvent("COMBAT_LOG_EVENT_UNFILTERED")',
        strategy: 'injected-regression',
        summary: 'replaces WSL002 with WSL008',
      }),
    });
    expect(res.changed).toBe(false);
    expect(res.patchedSource).toBe(sample);
    expect(res.rejected).toHaveLength(1);
    expect(res.rejected[0].reason).toBe('introduced-new-findings');
  });

  it('rejects a patch when verifyHarness fails and never emits unverified edits', async () => {
    const res = await autofixSource(sample, 'HarnessFail.lua', api, {
      strict: true,
      verifyHarness: async () => ({ ok: false, reason: 'sim runtime error in OnEvent' }),
    });
    expect(res.changed).toBe(false);
    expect(res.patchedSource).toBe(sample);
    expect(res.applied).toHaveLength(0);
    expect(res.rejected).toHaveLength(1);
    expect(res.rejected[0].reason).toBe('harness-failed');
    expect(res.rejected[0].detail).toContain('sim runtime error');
  });

  it('skips non-auto-fixable rules (WSL008, WSL018) while still fixing verified taint findings', async () => {
    const src = [
      'frame:RegisterEvent("COMBAT_LOG_EVENT_UNFILTERED")',
      'local hp = UnitHealth("target")',
      'if hp > 0 then print("hi") end',
      '',
    ].join('\n');

    const res = await autofixSource(src, 'Mixed.lua', api, { strict: true });
    expect(res.changed).toBe(true);
    expect(res.applied).toHaveLength(1);
    expect(res.skipped).toHaveLength(1);
    expect(res.skipped[0].ruleId).toBe('WSL008');
    expect(res.afterCount).toBe(1);
    expect(res.findings[0].ruleId).toBe('WSL008');
  });
});

describe('autofix multi-file .toc, createSimVerifier, and CLI --fix / --fix-dry-run', () => {
  it('fixes cross-file .toc taint findings using Pass 1 summaries', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wsl-af-toc-'));
    try {
      await writeFile(join(dir, 'Addon.toc'), '## Interface: 120107\nA.lua\nB.lua\n');
      await writeFile(join(dir, 'A.lua'), 'local _, ns = ...\nns.hp = UnitHealth("target")\n');
      await writeFile(join(dir, 'B.lua'), 'local _, ns = ...\nif ns.hp > 0 then print("alive") end\n');

      const res = await autofix(dir, { strict: true, dryRun: false });
      expect(res.autofix.appliedCount).toBe(1);
      expect(res.autofix.filesWritten).toBe(1);
      expect(res.findings).toHaveLength(0);

      const updatedB = await readFile(join(dir, 'B.lua'), 'utf8');
      expect(updatedB).toContain('if not issecretvalue(ns.hp) and ns.hp > 0 then');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('supports createSimVerifier for passing and failing external sim harnesses', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wsl-af-sim-'));
    try {
      const addonDir = join(dir, 'MyAddon');
      await writeFile(join(dir, 'pass-sim.mjs'), 'process.exit(0);\n');
      await writeFile(join(dir, 'fail-sim.mjs'), 'console.error("sim boom"); process.exit(1);\n');
      const { mkdir } = await import('node:fs/promises');
      await mkdir(addonDir, { recursive: true });
      await writeFile(join(addonDir, 'MyAddon.toc'), '## Interface: 120107\nCore.lua\n');
      const luaSrc = 'local hp = UnitHealth("target")\nif hp > 0 then print("ok") end\n';
      await writeFile(join(addonDir, 'Core.lua'), luaSrc);

      const failVerifier = createSimVerifier({ simPath: join(dir, 'fail-sim.mjs'), addonDir });
      const failRes = await autofix(addonDir, { strict: true, dryRun: false, verifyHarness: failVerifier });
      expect(failRes.autofix.appliedCount).toBe(0);
      expect(failRes.autofix.rejectedCount).toBe(1);
      expect(failRes.autofix.filesWritten).toBe(0);
      expect(await readFile(join(addonDir, 'Core.lua'), 'utf8')).toBe(luaSrc);

      const passVerifier = createSimVerifier({ simPath: join(dir, 'pass-sim.mjs'), addonDir });
      const passRes = await autofix(addonDir, { strict: true, dryRun: false, verifyHarness: passVerifier });
      expect(passRes.autofix.appliedCount).toBe(1);
      expect(passRes.autofix.filesWritten).toBe(1);
      expect(passRes.findings).toHaveLength(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('CLI --fix-dry-run reports unified diff and JSON without touching disk; --fix writes verified edits', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wsl-af-cli-'));
    try {
      const file = join(dir, 'UnitFrame.lua');
      const original = [
        'local hp = UnitHealth("target")',
        'local inRange = UnitInRange("target")',
        'if hp > 10 then print("hi") end',
        'if inRange then',
        '  frame:SetAlpha(1)',
        'else',
        '  frame:SetAlpha(0.5)',
        'end',
        '',
      ].join('\n');
      await writeFile(file, original);

      const dryStylish = await runCli(['--strict', '--fix-dry-run', file], dir);
      expect(dryStylish.code).toBe(0);
      expect(dryStylish.stdout).toContain('autofix (dry-run): 2 verified fixes across 1 file');
      expect(dryStylish.stdout).toContain('--- a/');
      expect(dryStylish.stdout).toContain('C_CurveUtil.EvaluateColorValueFromBoolean');
      expect(await readFile(file, 'utf8')).toBe(original);

      const dryJson = await runCli(['--strict', '--fix-dry-run', '--format=json', file], dir);
      expect(dryJson.code).toBe(0);
      const parsed = JSON.parse(dryJson.stdout);
      expect(parsed.autofix.dryRun).toBe(true);
      expect(parsed.autofix.appliedCount).toBe(2);
      expect(parsed.autofix.filesWritten).toBe(0);
      expect(parsed.summary.errors).toBe(0);

      const applied = await runCli(['--strict', '--fix', file], dir);
      expect(applied.code).toBe(0);
      expect(applied.stdout).toContain('autofix (applied): 2 verified fixes across 1 file');
      expect(await readFile(file, 'utf8')).not.toBe(original);

      const recheck = await runCli(['--strict', file], dir);
      expect(recheck.code).toBe(0);
      expect(recheck.stdout.trim()).toBe('0 errors, 0 warnings');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('CLI rejects combining --fix and --fix-dry-run', async () => {
    const r = await runCli(['--fix', '--fix-dry-run', 'test/fixtures/clean']);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/use either --fix or --fix-dry-run/);
  });

  it('buildUnifiedDiff returns empty string for identical inputs and valid hunks for edits', () => {
    expect(buildUnifiedDiff('a.lua', 'x\n', 'x\n')).toBe('');
    const diff = buildUnifiedDiff('a.lua', 'a\nb\nc\n', 'a\nB\nc\n');
    expect(diff).toContain('--- a/a.lua');
    expect(diff).toContain('+++ b/a.lua');
    expect(diff).toContain('-b');
    expect(diff).toContain('+B');
  });
});
