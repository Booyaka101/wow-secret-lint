import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Finding } from '../src/types.js';
import { runCli as run } from './helpers.js';

const HERE = dirname(fileURLToPath(import.meta.url));

describe('cli', () => {
  it('exits 0 with no findings on the clean fixture', async () => {
    const r = await run(['test/fixtures/clean']);
    expect(r.stdout.trim()).toBe('0 errors, 0 warnings');
    expect(r.code).toBe(0);
  });

  it('reproduces the documented worked example byte for byte', async () => {
    const r = await run(['--strict', 'Core/UnitFrame.lua'], join(HERE, 'fixtures', 'worked-example'));
    expect(r.stdout).toBe(
      [
        "Core/UnitFrame.lua:3:13  error  WSL001  arithmetic on a secret value: 'hp' derives from UnitHealth() (SecretReturns=true)",
        "Core/UnitFrame.lua:4:4   error  WSL002  comparison of a secret value: 'hp' derives from UnitHealth() (SecretReturns=true)",
        '2 errors, 0 warnings',
        '',
      ].join('\n')
    );
    expect(r.code).toBe(1);
  });

  it('exits 0 once the worked example is guarded', async () => {
    const r = await run(['--strict', 'Core/Guarded.lua'], join(HERE, 'fixtures', 'worked-example'));
    expect(r.stdout.trim()).toBe('0 errors, 0 warnings');
    expect(r.code).toBe(0);
  });

  it('exits 2 and reports a parse error without a stack trace', async () => {
    const r = await run(['test/fixtures/parse-error']);
    expect(r.stdout).toMatch(/broken\.lua:2:1\s+parse error/);
    expect(r.stdout).not.toMatch(/at .*\.[cm]?[jt]s:/);
    expect(r.code).toBe(2);
  });

  it('warns about a .toc entry that is missing on disk and keeps going', async () => {
    const r = await run(['test/fixtures/toc-missing']);
    expect(r.stdout).toMatch(/listed file not found on disk: Core\/Absent\.lua/);
    expect(r.stdout).toMatch(/Core\/Present\.lua:2:17\s+warning\s+WSL001/);
    expect(r.code).toBe(0);
  });

  it('emits valid GitHub annotations', async () => {
    const r = await run(['--strict', '--format=github', 'test/fixtures/rules/every-rule.lua']);
    const lines = r.stdout.trim().split('\n');
    expect(lines.filter((l) => /^::error file=[^,]+,line=\d+,col=\d+,title=/.test(l)).length).toBe(8);
    expect(lines.filter((l) => /^::warning file=/.test(l)).length).toBe(0);
    expect(lines.at(-1)).toMatch(/^::notice::8 errors, 0 warnings/);
  });

  it('emits parseable JSON', async () => {
    const r = await run(['--strict', '--format=json', 'test/fixtures/rules/every-rule.lua']);
    const parsed = JSON.parse(r.stdout) as { summary: { errors: number }; findings: Finding[] };
    expect(parsed.summary.errors).toBe(8);
    expect(parsed.findings[0].ruleId).toBe('WSL001');
  });

  it('exits 0 immediately for classic', async () => {
    const r = await run(['--game=classic', 'test/fixtures/rules/every-rule.lua']);
    expect(r.stdout.trim()).toBe('classic has no secret values; nothing to check');
    expect(r.code).toBe(0);
  });

  it('honours --disable', async () => {
    const r = await run(['--disable=WSL001,WSL002', '--format=json', 'test/fixtures/rules/every-rule.lua']);
    const parsed = JSON.parse(r.stdout) as { findings: Finding[] };
    expect(parsed.findings.map((f) => f.ruleId)).not.toContain('WSL001');
    expect(parsed.findings.map((f) => f.ruleId)).not.toContain('WSL002');
  });

  const COOLDOWN = 'test/fixtures/regressions/btwloadouts-67-unguarded-cooldown-compare/input.lua';

  it('honours --max-warnings', async () => {
    const strict = await run(['--conditional=warn', '--max-warnings=0', COOLDOWN]);
    expect(strict.code).toBe(1);
    const loose = await run(['--conditional=warn', COOLDOWN]);
    expect(loose.code).toBe(0);
  });

  it('leaves conditionally secret APIs alone by default', async () => {
    const r = await run([COOLDOWN]);
    expect(r.stdout.trim()).toBe('0 errors, 0 warnings');
    expect(r.code).toBe(0);
  });

  it('surfaces conditionally secret APIs with --conditional=warn', async () => {
    const r = await run(['--conditional=warn', COOLDOWN]);
    expect(r.stdout).toMatch(/warning\s+WSL002\s+comparison of a secret value/);
    expect(r.stdout).toMatch(/SecretWhenCooldownsRestricted/);
    expect(r.code).toBe(0);
  });

  it('raises conditional findings to errors with --conditional=error', async () => {
    const r = await run(['--conditional=error', COOLDOWN]);
    expect(r.stdout).toMatch(/error\s+WSL002/);
    expect(r.code).toBe(1);
  });

  it('honours --secret-guard for a custom wrapper name', async () => {
    const r = await run(['--strict', '--format=json', '--secret-guard=IsSecret', 'test/fixtures/rules/every-rule.lua']);
    expect(JSON.parse(r.stdout).summary.errors).toBe(8);
  });

  it('does not fail the build on SecretReturns findings by default', async () => {
    const r = await run(['Core/UnitFrame.lua'], join(HERE, 'fixtures', 'worked-example'));
    expect(r.stdout).toMatch(/warning\s+WSL001/);
    expect(r.code).toBe(0);
  });

  it('WSL008 alone fails the build with no flags, because it is deterministic', async () => {
    const r = await run(['test/fixtures/regressions/combat-log-event-registration/input.lua']);
    expect(r.code).toBe(1);
  });

  it('prints the rule table', async () => {
    const r = await run(['--rules']);
    expect(r.stdout).toMatch(/WSL001\s+error\s+arithmetic on a secret value/);
    expect(r.stdout).toMatch(/warcraft\.wiki\.gg\/wiki\/Secret_Values/);
    expect(r.code).toBe(0);
  });

  it('prints the version, then the snapshot it runs against', async () => {
    const r = await run(['--version']);
    const [version, about] = r.stdout.trim().split('\n');
    // Read the expected value rather than restating it: a literal here went
    // stale across a release and only a clean-install check caught it.
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(version).toBe(pkg.version);
    // A later build is what the weekly refresh exists to pick up, so pin only the floor.
    const match = about.match(/^snapshot 12\.1\.7 \(build (\d+)\), generated /);
    expect(match).not.toBeNull();
    expect(Number(match![1])).toBeGreaterThanOrEqual(71319);
  });

  it('fails clearly on a path that does not exist', async () => {
    const r = await run(['no/such/place']);
    expect(r.stderr).toMatch(/no such file or directory: no\/such\/place/);
    expect(r.stderr).not.toMatch(/at .*\.[cm]?[jt]s:/);
    expect(r.code).toBe(2);
  });

  it('fails clearly on an unknown option', async () => {
    const r = await run(['--nope', 'test/fixtures/clean']);
    expect(r.stderr).toMatch(/unknown option "--nope"/);
    expect(r.code).toBe(2);

    const prefixCollision = await run(['--formatter', 'test/fixtures/clean']);
    expect(prefixCollision.stderr).toMatch(/unknown option "--formatter"/);
    expect(prefixCollision.code).toBe(2);

    const blankMax = await run(['--max-warnings=', 'test/fixtures/clean']);
    expect(blankMax.stderr).toMatch(/--max-warnings needs a number/);
    expect(blankMax.code).toBe(2);
  });

  it('fails clearly on an unknown format', async () => {
    const r = await run(['--format=xml', 'test/fixtures/clean']);
    expect(r.stderr).toMatch(/unknown format "xml"/);
    expect(r.code).toBe(2);
  });

  it('fails clearly on an unknown rule id in --disable', async () => {
    const r = await run(['--disable=WSL999', 'test/fixtures/clean']);
    expect(r.stderr).toMatch(/unknown rule id "WSL999"/);
    expect(r.code).toBe(2);
  });

  it('fails clearly on a missing snapshot', async () => {
    const r = await run(['--snapshot=no/such/snapshot.json', 'test/fixtures/clean']);
    expect(r.stderr).toMatch(/API snapshot missing/);
    expect(r.code).toBe(2);
  });

  it('prints usage when given no path', async () => {
    const r = await run([]);
    expect(r.stderr).toMatch(/no path given/);
    expect(r.stderr).toMatch(/Usage:/);
    expect(r.code).toBe(2);
  });

  it('rejects a non-Lua file with a clear message', async () => {
    const r = await run(['package.json']);
    expect(r.stderr).toMatch(/not a Lua or \.toc file/);
    expect(r.code).toBe(2);
  });
});

describe('cli baseline gating', () => {
  const ADDON = (extra = '') =>
    [
      'local hp = UnitHealth("player")',
      'if hp > 5 then print("big") end',
      extra,
      '',
    ].join('\n');

  async function withAddon<T>(extra: string, fn: (dir: string) => Promise<T>): Promise<T> {
    const dir = await mkdtemp(join(tmpdir(), 'wsl-baseline-'));
    await writeFile(join(dir, 'Addon.lua'), ADDON(extra));
    await writeFile(join(dir, 'Addon.toc'), '## Interface: 120105\nAddon.lua\n');
    return fn(dir);
  }

  it('exits 0 on unchanged code with the baseline applied', async () => {
    await withAddon('', async (dir) => {
      const base = join(dir, 'baseline.json');
      const w = await run(['--write-baseline=' + base, dir]);
      expect(w.code).toBe(0);
      const recorded = JSON.parse(readFileSync(base, 'utf8'));
      expect(recorded.tool).toBe('wow-secret-lint');
      expect(recorded.entries.length).toBeGreaterThan(0);

      const r = await run(['--baseline=' + base, dir]);
      expect(r.stdout).toMatch(/findings? suppressed by baseline/);
      expect(r.stdout).toMatch(/0 errors, 0 warnings/);
      expect(r.code).toBe(0);
    });
  });

  it('exits 1 on a finding that is new since the baseline', async () => {
    await withAddon('', async (dir) => {
      const base = join(dir, 'baseline.json');
      await run(['--write-baseline=' + base, dir]);
      await writeFile(join(dir, 'Addon.lua'), ADDON('if #hp > 0 then print("len") end'));

      const r = await run(['--baseline=' + base, dir]);
      expect(r.stdout).toMatch(/WSL004/);
      expect(r.code).toBe(1);
    });
  });

  it('lets an explicit --max-warnings override the gating', async () => {
    await withAddon('', async (dir) => {
      const base = join(dir, 'baseline.json');
      await run(['--write-baseline=' + base, dir]);
      await writeFile(join(dir, 'Addon.lua'), ADDON('if #hp > 0 then print("len") end'));

      const r = await run(['--baseline=' + base, '--max-warnings=5', dir]);
      expect(r.code).toBe(0);
    });
  });

  it('stays at 0 when a recorded finding is fixed, and says to re-record', async () => {
    await withAddon('', async (dir) => {
      const base = join(dir, 'baseline.json');
      await run(['--write-baseline=' + base, dir]);
      await writeFile(join(dir, 'Addon.lua'), 'print("clean")\n');

      const r = await run(['--baseline=' + base, dir]);
      expect(r.stdout).toMatch(/0 errors, 0 warnings/);
      expect(r.stdout).toMatch(/no longer match, re-record/);
      expect(r.code).toBe(0);
    });
  });
});
