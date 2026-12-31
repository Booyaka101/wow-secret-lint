import { describe, it, expect } from 'vitest';
import { execSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVolatile, sameContent, comparePatch, guardRefresh } from '../scripts/guard-refresh.js';

// scripts/guard-refresh.mjs is CI glue for .github/workflows/refresh-snapshot.yml. It drops a
// refresh on two counts. The snapshot's `generated` timestamp changes on every --refresh even
// when the underlying API data does not, so an unguarded commit would open a new no-op pull
// request every week forever (this happened for real on 2026-08-24, PR #1). And the mirror
// tags a patch before it moves `live`, so a refresh from `live` can walk the vendored snapshot
// backwards a patch (this happened for real on 2026-09-14: live was 12.1.0 build 69814 while
// the vendored snapshot was 12.1.5 build 69594, and the whole 12.1.5 rule suite went red).
//
// Exercised against a throwaway git repo, never the real tracked snapshot, because vitest
// runs test files in parallel and other files read data/api-snapshot.json concurrently.

describe('pure comparison', () => {
  it('ignores generated and files, compares everything else', () => {
    const a = { generated: 't1', files: 612, functionCount: 10098, functions: { X: 1 } };
    const b = { generated: 't2', files: 613, functionCount: 10098, functions: { X: 1 } };
    expect(sameContent(a, b)).toBe(true);
  });

  it('catches a real content difference', () => {
    const a = { generated: 't1', functionCount: 10098 };
    const b = { generated: 't2', functionCount: 10099 };
    expect(sameContent(a, b)).toBe(false);
  });

  it('strips the rebuild metadata and nothing else', () => {
    const stripped = stripVolatile({ generated: 't', files: 1, ref: 'live', commit: 'c', source: 's', build: 1, keep: 'me' });
    expect(stripped).toEqual({ build: 1, keep: 'me' });
  });
});

describe('comparePatch', () => {
  it('orders by segment, not by string', () => {
    expect(comparePatch('12.1.0', '12.1.5')).toBe(-1);
    expect(comparePatch('12.1.5', '12.1.0')).toBe(1);
    expect(comparePatch('12.10.0', '12.9.0')).toBe(1);
    expect(comparePatch('12.1.5', '12.1.5')).toBe(0);
  });

  it('pads a shorter version with zeros', () => {
    expect(comparePatch('12.1', '12.1.0')).toBe(0);
    expect(comparePatch('12.1', '12.1.5')).toBe(-1);
    expect(comparePatch('12.2', '12.1.5')).toBe(1);
  });

  it('sorts a missing or unreadable patch below every real one', () => {
    expect(comparePatch(null, '12.1.5')).toBe(-1);
    expect(comparePatch(undefined, '12.1.5')).toBe(-1);
    expect(comparePatch('', '12.1.5')).toBe(-1);
    expect(comparePatch(null, null)).toBe(0);
    expect(comparePatch('12.1.5', null)).toBe(1);
  });
});

describe('guardRefresh, against a real throwaway git repo', () => {
  function makeRepo() {
    const dir = mkdtempSync(join(tmpdir(), 'wsl-skip-'));
    const run = (cmd: string) => execSync(cmd, { cwd: dir, stdio: 'pipe' });
    run('git init -q');
    run('git config user.email test@example.com');
    run('git config user.name test');
    return { dir, run };
  }

  it('reverts the file when only the timestamp differs from HEAD', () => {
    const { dir, run } = makeRepo();
    writeFileSync(join(dir, 'snap.json'), JSON.stringify({ generated: 'old', functionCount: 5 }));
    run('git add snap.json');
    run('git commit -q -m init');

    writeFileSync(join(dir, 'snap.json'), JSON.stringify({ generated: 'new', functionCount: 5 }));
    const before = run('git diff --stat snap.json').toString();
    expect(before).not.toBe('');

    const result = guardRefresh('snap.json', dir);
    expect(result.reverted).toBe(true);
    expect(result.reason).toBe('unchanged');
    expect(run('git diff --stat snap.json').toString()).toBe('');
    rmSync(dir, { recursive: true, force: true });
  });

  it('leaves a genuine functional change in place', () => {
    const { dir, run } = makeRepo();
    writeFileSync(join(dir, 'snap.json'), JSON.stringify({ generated: 'old', functionCount: 5 }));
    run('git add snap.json');
    run('git commit -q -m init');

    writeFileSync(join(dir, 'snap.json'), JSON.stringify({ generated: 'new', functionCount: 6 }));
    const result = guardRefresh('snap.json', dir);
    expect(result.reverted).toBe(false);
    expect(result.reason).toBe(null);
    expect(run('git diff --stat snap.json').toString()).not.toBe('');
    rmSync(dir, { recursive: true, force: true });
  });

  it('is a no-op on an already-clean tree', () => {
    const { dir, run } = makeRepo();
    writeFileSync(join(dir, 'snap.json'), JSON.stringify({ generated: 'old', functionCount: 5 }));
    run('git add snap.json');
    run('git commit -q -m init');

    const result = guardRefresh('snap.json', dir);
    expect(result.reverted).toBe(true);
    expect(run('git diff --stat snap.json').toString()).toBe('');
    rmSync(dir, { recursive: true, force: true });
  });
});

function commitSnapshot(snapshot: Record<string, unknown>) {
  const dir = mkdtempSync(join(tmpdir(), 'wsl-guard-'));
  const run = (cmd: string) => execSync(cmd, { cwd: dir, stdio: 'pipe' });
  run('git init -q');
  run('git config user.email test@example.com');
  run('git config user.name test');
  writeFileSync(join(dir, 'snap.json'), JSON.stringify(snapshot));
  run('git add snap.json');
  run('git commit -q -m init');
  return { dir, run };
}

describe('the downgrade guard, against a real throwaway git repo', () => {
  // The 2026-09-14 failure exactly: `live` was a later 12.1.0 build than the 12.1.5 tag we
  // vendored from, so the content genuinely differed and the old guard kept it.
  it('reverts a newer build of an older patch', () => {
    const { dir, run } = commitSnapshot({ generated: 'old', patch: '12.1.5', build: 69594, functionCount: 10101 });
    writeFileSync(
      join(dir, 'snap.json'),
      JSON.stringify({ generated: 'new', patch: '12.1.0', build: 69814, functionCount: 10080 })
    );

    const result = guardRefresh('snap.json', dir);
    expect(result).toMatchObject({ reverted: true, reason: 'older-patch', patch: '12.1.0', committedPatch: '12.1.5' });
    expect(run('git diff --stat snap.json').toString()).toBe('');
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps the refresh once the ref catches up to the vendored patch', () => {
    const { dir, run } = commitSnapshot({ generated: 'old', patch: '12.1.5', build: 69594, functionCount: 10101 });
    writeFileSync(
      join(dir, 'snap.json'),
      JSON.stringify({ generated: 'new', patch: '12.1.5', build: 69900, functionCount: 10105 })
    );

    const result = guardRefresh('snap.json', dir);
    expect(result).toMatchObject({ reverted: false, reason: null });
    expect(run('git diff --stat snap.json').toString()).not.toBe('');
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps the refresh on a newer patch', () => {
    const { dir, run } = commitSnapshot({ generated: 'old', patch: '12.1.5', build: 69594, functionCount: 10101 });
    writeFileSync(
      join(dir, 'snap.json'),
      JSON.stringify({ generated: 'new', patch: '12.2.0', build: 70100, functionCount: 10300 })
    );

    const result = guardRefresh('snap.json', dir);
    expect(result).toMatchObject({ reverted: false, reason: null });
    expect(run('git diff --stat snap.json').toString()).not.toBe('');
    rmSync(dir, { recursive: true, force: true });
  });

  // --refresh writes the build stamp from the mirror's head commit message and tolerates a
  // failure to read it. A snapshot that cannot say what it is must not replace one that can.
  it('reverts a refresh that lost its build stamp', () => {
    const { dir, run } = commitSnapshot({ generated: 'old', patch: '12.1.5', build: 69594, functionCount: 10101 });
    writeFileSync(
      join(dir, 'snap.json'),
      JSON.stringify({ generated: 'new', patch: null, build: null, functionCount: 10101 })
    );

    const result = guardRefresh('snap.json', dir);
    expect(result).toMatchObject({ reverted: true, reason: 'older-patch' });
    expect(run('git diff --stat snap.json').toString()).toBe('');
    rmSync(dir, { recursive: true, force: true });
  });
});

// The mirror moves a patch tag forward across PTR builds: 12.1.5 pointed at 69594 on
// 2026-09-03 and at 69952 by 2026-09-26, with C_Intl changing underneath it.
describe('builds within one patch, against a real throwaway git repo', () => {
  const VENDORED = { generated: 'old', patch: '12.1.5', build: 69594, functionCount: 10250 };

  it('keeps a higher build of the same patch whose content differs', () => {
    const { dir, run } = commitSnapshot(VENDORED);
    writeFileSync(join(dir, 'snap.json'), JSON.stringify({ ...VENDORED, generated: 'new', build: 69952, functionCount: 10242 }));

    const result = guardRefresh('snap.json', dir);
    expect(result).toMatchObject({ reverted: false, reason: null, build: 69952, committedBuild: 69594 });
    expect(run('git diff --stat snap.json').toString()).not.toBe('');
    rmSync(dir, { recursive: true, force: true });
  });

  it('reverts a lower build of the same patch', () => {
    const { dir, run } = commitSnapshot({ ...VENDORED, build: 69952, functionCount: 10242 });
    writeFileSync(join(dir, 'snap.json'), JSON.stringify({ ...VENDORED, generated: 'new' }));

    const result = guardRefresh('snap.json', dir);
    expect(result).toMatchObject({ reverted: true, reason: 'older-build', build: 69594, committedBuild: 69952 });
    expect(run('git diff --stat snap.json').toString()).toBe('');
    rmSync(dir, { recursive: true, force: true });
  });

  it('reverts a rebuild of the same patch and build whose content is unchanged', () => {
    const { dir, run } = commitSnapshot(VENDORED);
    writeFileSync(join(dir, 'snap.json'), JSON.stringify({ ...VENDORED, generated: 'new' }));

    const result = guardRefresh('snap.json', dir);
    expect(result).toMatchObject({ reverted: true, reason: 'unchanged' });
    expect(run('git diff --stat snap.json').toString()).toBe('');
    rmSync(dir, { recursive: true, force: true });
  });

  it('reverts live once it reaches the vendored build, even from another mirror commit', () => {
    const { dir, run } = commitSnapshot({ ...VENDORED, ref: '12.1.5', commit: 'aaa' });
    writeFileSync(join(dir, 'snap.json'), JSON.stringify({ ...VENDORED, generated: 'new', ref: 'live', commit: 'bbb' }));

    expect(guardRefresh('snap.json', dir)).toMatchObject({ reverted: true, reason: 'unchanged' });
    expect(run('git diff --stat snap.json').toString()).toBe('');
    rmSync(dir, { recursive: true, force: true });
  });

  it('reverts a same-patch refresh that lost its build stamp', () => {
    const { dir, run } = commitSnapshot(VENDORED);
    writeFileSync(join(dir, 'snap.json'), JSON.stringify({ ...VENDORED, generated: 'new', build: null, functionCount: 10251 }));

    const result = guardRefresh('snap.json', dir);
    expect(result).toMatchObject({ reverted: true, reason: 'older-build' });
    expect(run('git diff --stat snap.json').toString()).toBe('');
    rmSync(dir, { recursive: true, force: true });
  });

  // The scheduled run refreshes from the vendored tag, then from live. The second guard has to
  // judge live against the kept tag refresh, not HEAD, or a later 12.1.0 build would compare
  // against 12.1.5 69594, lose, and take the kept 69952 refresh down with it.
  it('judges a second refresh against the copy taken before it, and restores that copy', () => {
    const { dir, run } = commitSnapshot(VENDORED);
    const tagRefresh = JSON.stringify({ ...VENDORED, generated: 'tag', build: 69952, functionCount: 10242 });
    writeFileSync(join(dir, 'snap.json'), tagRefresh);
    expect(guardRefresh('snap.json', dir)).toMatchObject({ reverted: false });

    writeFileSync(join(dir, 'before-live.json'), tagRefresh);
    writeFileSync(
      join(dir, 'snap.json'),
      JSON.stringify({ generated: 'live', patch: '12.1.0', build: 69990, functionCount: 10080 })
    );
    const result = guardRefresh('snap.json', dir, 'before-live.json');
    expect(result).toMatchObject({ reverted: true, reason: 'older-patch', committedPatch: '12.1.5', committedBuild: 69952 });
    expect(readFileSync(join(dir, 'snap.json'), 'utf8')).toBe(tagRefresh);
    rmSync(dir, { recursive: true, force: true });
  });
});
