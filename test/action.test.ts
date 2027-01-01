import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ACTION, ROOT } from './helpers.js';

function runAction(inputs: Record<string, string>, cwd = ROOT) {
  const dir = mkdtempSync(join(tmpdir(), 'wsl-action-e2e-'));
  const outputPath = join(dir, 'github_output.txt');
  const summaryPath = join(dir, 'github_summary.md');
  writeFileSync(outputPath, '', 'utf8');
  writeFileSync(summaryPath, '', 'utf8');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GITHUB_OUTPUT: outputPath,
    GITHUB_STEP_SUMMARY: summaryPath,
  };
  for (const [k, v] of Object.entries(inputs)) {
    env[`INPUT_${k.toUpperCase()}`] = v;
  }
  const r = spawnSync(process.execPath, [ACTION], { cwd, env, encoding: 'utf8' });
  const githubOutput = readFileSync(outputPath, 'utf8');
  const githubSummary = readFileSync(summaryPath, 'utf8');
  rmSync(dir, { recursive: true, force: true });
  return {
    code: r.status,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
    githubOutput,
    githubSummary,
  };
}

describe('GitHub Action entrypoint (dist/action/index.js)', () => {
  it('exits 0 on clean fixtures and writes outputs + step summary', () => {
    const r = runAction({ path: 'test/fixtures/clean', format: 'github' });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('::notice::0 errors, 0 warnings from wow-secret-lint');
    expect(r.githubOutput).toContain('errors=0\n');
    expect(r.githubOutput).toContain('warnings=0\n');
    expect(r.githubSummary).toContain('_No findings._');
  });

  it('exits 1 and annotates findings under --strict', () => {
    const r = runAction({
      path: 'test/fixtures/worked-example/Core/UnitFrame.lua',
      args: '--strict',
      format: 'github',
    });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('::error file=');
    expect(r.githubOutput).toContain('errors=2\n');
    expect(r.githubSummary).toContain('**2 error(s), 0 warning(s)**');
  });

  it('exits 0 immediately for --game=classic', () => {
    const r = runAction({ path: 'test/fixtures/clean', args: '--game=classic' });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('classic has no secret values');
    expect(r.githubOutput).toContain('errors=0\n');
    expect(r.githubOutput).toContain('warnings=0\n');
  });

  it('exits 2 with ::error:: on unknown args or format', () => {
    const badArg = runAction({ path: 'test/fixtures/clean', args: '--bogus' });
    expect(badArg.code).toBe(2);
    expect(badArg.stdout).toContain('::error::unknown value in "args": --bogus');

    const badFmt = runAction({ path: 'test/fixtures/clean', format: 'xml' });
    expect(badFmt.code).toBe(2);
    expect(badFmt.stdout).toContain('::error::unknown format "xml"');
  });

  it('exits 2 on missing option values or blank --max-warnings', () => {
    const missingVal = runAction({ path: 'test/fixtures/clean', args: '--conditional' });
    expect(missingVal.code).toBe(2);
    expect(missingVal.stdout).toContain('::error::--conditional needs a value');

    const emptyMax = runAction({ path: 'test/fixtures/clean', args: '--max-warnings=' });
    expect(emptyMax.code).toBe(2);
    expect(emptyMax.stdout).toContain('::error::--max-warnings needs a number');
  });
});
