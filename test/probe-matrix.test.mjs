// Empirical probe-matrix ingestion tests (consuming WhyHidden /whh probe export JSON).

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lint, parseProbeMatrix, summarizeProbeMatrix, applyProbeMatrix, loadSnapshot } from '../src/index.mjs';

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

// Exact schemaVersion 1 export shape emitted by WhyHidden /whh probe export.
function sampleProbeMatrix() {
  return {
    schemaVersion: 1,
    addon: 'WhyHidden',
    snapshots: [
      {
        timestamp: 1734700000,
        clientBuild: { version: '12.1.7', build: '71423', interface: 120107 },
        context: {
          instanceType: 'arena',
          instanceName: 'Nagrand Arena',
          inCombat: true,
          hasSecretRestrictions: true,
          unitToken: 'target',
        },
        predicates: { HasSecretRestrictions: true, ShouldAurasBeSecret: true },
        apis: {
          UnitHealth: { status: 'secret', anySecret: true, returns: [{ index: 1, secret: true, type: 'number' }] },
          UnitInRange: {
            status: 'plain',
            anySecret: false,
            returns: [
              { index: 1, secret: false, type: 'boolean' },
              { index: 2, secret: false, type: 'boolean' },
            ],
          },
          UnitGetTotalHealAbsorbs: { status: 'empty', anySecret: false, returns: [{ index: 1, secret: false, type: 'nil' }] },
          'C_CustomEmpirical.GetHiddenMetric': {
            status: 'secret',
            anySecret: true,
            returns: [{ index: 1, secret: true, type: 'number' }],
          },
        },
      },
      {
        timestamp: 1734700010,
        clientBuild: { version: '12.1.7', build: '71423', interface: 120107 },
        context: {
          instanceType: 'arena',
          instanceName: 'Nagrand Arena',
          inCombat: false,
          hasSecretRestrictions: true,
          unitToken: 'player',
        },
        predicates: { HasSecretRestrictions: true },
        apis: {
          UnitHealth: { status: 'plain', anySecret: false, returns: [{ index: 1, secret: false, type: 'number' }] },
          UnitInRange: {
            status: 'plain',
            anySecret: false,
            returns: [
              { index: 1, secret: false, type: 'boolean' },
              { index: 2, secret: false, type: 'boolean' },
            ],
          },
        },
      },
    ],
  };
}

let dir;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'wsl-probe-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('probe-matrix validation and aggregation', () => {
  it('summarizes verdicts accurately and never downgrades from empty or unrestricted plain observations', () => {
    const summary = summarizeProbeMatrix(sampleProbeMatrix());
    expect(summary.snapshotCount).toBe(2);
    expect(summary.observations.UnitHealth.verdict).toBe('conditional-secret');
    expect(summary.observations.UnitInRange.verdict).toBe('plain-under-restrictions');
    expect(summary.observations.UnitGetTotalHealAbsorbs.verdict).toBe('indeterminate');
    expect(summary.observations['C_CustomEmpirical.GetHiddenMetric'].verdict).toBe('secret');
  });

  it('rejects unsupported schema versions and malformed payloads', () => {
    expect(() => parseProbeMatrix({ schemaVersion: 99, snapshots: [] })).toThrow(/unsupported schemaVersion/);
    expect(() => parseProbeMatrix('not an object')).toThrow(/JSON object/);
    expect(() => parseProbeMatrix({ foo: 'bar' })).toThrow(/snapshots/);
  });

  it('does not mutate the cached API snapshot when applying a probe matrix', async () => {
    const baseApi = await loadSnapshot();
    expect(baseApi.functions.UnitInRange.secretReturns).toBe(true);
    expect(baseApi.functions['C_CustomEmpirical.GetHiddenMetric']).toBeUndefined();

    const { api: augmented, summary } = applyProbeMatrix(baseApi, sampleProbeMatrix());
    expect(augmented.functions.UnitInRange.secretReturns).toBe(false);
    expect(augmented.functions['C_CustomEmpirical.GetHiddenMetric'].secretReturns).toBe(true);
    expect(summary.confirmedSecret).toContain('UnitHealth');
    expect(summary.downgradedPlain).toContain('UnitInRange');
    expect(summary.promotedSecret).toContain('C_CustomEmpirical.GetHiddenMetric');

    // Original cached snapshot remains untouched.
    expect(baseApi.functions.UnitInRange.secretReturns).toBe(true);
    expect(baseApi.functions['C_CustomEmpirical.GetHiddenMetric']).toBeUndefined();
  });

  it('never downgrades a static SecretReturns API if only observed plain while restrictions were off', async () => {
    const baseApi = await loadSnapshot();
    const unrestrictedOnly = {
      schemaVersion: 1,
      addon: 'WhyHidden',
      snapshots: [
        {
          context: { instanceType: 'none', hasSecretRestrictions: false, unitToken: 'target' },
          apis: {
            UnitInRange: { status: 'plain', anySecret: false, returns: [{ index: 1, secret: false, type: 'boolean' }] },
          },
        },
      ],
    };
    const { api: augmented, summary } = applyProbeMatrix(baseApi, unrestrictedOnly);
    expect(augmented.functions.UnitInRange.secretReturns).toBe(true);
    expect(summary.downgradedPlain).toEqual([]);
  });
});

describe('--probe-matrix end-to-end linting and CLI', () => {
  it('overrides downgraded APIs, promotes empirically secret APIs, and annotates confirmed ones', async () => {
    const luaPath = join(dir, 'ProbeAddon.lua');
    await writeFile(
      luaPath,
      [
        'local hp = UnitHealth("target")',
        'local x = hp + 1',
        'local inRange = UnitInRange("target")',
        'if inRange then print("near") end',
        'local absorbs = UnitGetTotalHealAbsorbs("target")',
        'local y = absorbs + 1',
        'local custom = C_CustomEmpirical.GetHiddenMetric()',
        'local z = custom + 1',
      ].join('\n'),
      'utf8'
    );
    const matrixPath = join(dir, 'probe-matrix.json');
    await writeFile(matrixPath, JSON.stringify(sampleProbeMatrix(), null, 2), 'utf8');

    // Baseline without probe matrix: UnitHealth (L2), UnitInRange (L4), UnitGetTotalHealAbsorbs (L6); custom missed.
    const baseRes = await lint(luaPath, { cwd: dir });
    expect(baseRes.findings.map((f) => `${f.line}:${f.ruleId}`)).toEqual(['2:WSL001', '4:WSL007', '6:WSL001']);

    // With probe matrix via CLI: UnitInRange downgraded (L4 gone), custom promoted (L8 added), UnitGetTotalHealAbsorbs kept (empty != plain).
    const cliRes = await runCli(['--probe-matrix', matrixPath, '--format=json', luaPath], dir);
    expect(cliRes.code).toBe(0); // warnings only without --strict
    const parsed = JSON.parse(cliRes.stdout);
    expect(parsed.findings.map((f) => `${f.line}:${f.ruleId}`)).toEqual(['2:WSL001', '6:WSL001', '8:WSL001']);
    expect(parsed.findings[0].message).toContain('confirmed secret by probe matrix');
    expect(parsed.findings[2].message).toContain('C_CustomEmpirical.GetHiddenMetric');
  });

  it('exits 2 on a missing or malformed --probe-matrix file', async () => {
    const luaPath = join(dir, 'Empty.lua');
    await writeFile(luaPath, 'local x = 1\n', 'utf8');
    const missing = await runCli(['--probe-matrix', join(dir, 'nope.json'), luaPath], dir);
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain('cannot read probe matrix');
  });
});
