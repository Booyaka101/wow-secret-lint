#!/usr/bin/env node
// Used by .github/workflows/refresh-snapshot.yml after --refresh regenerates the snapshot,
// to revert no-op timestamp refreshes and older patch/build downgrades.

import { execSync } from 'node:child_process';
import { readFileSync, copyFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export interface SnapshotLike {
  generated?: unknown;
  files?: unknown;
  ref?: unknown;
  commit?: unknown;
  source?: unknown;
  patch?: string | null;
  build?: number | null;
  [key: string]: unknown;
}

/** Drop the rebuild metadata fields that change independently of the API surface. */
export function stripVolatile(snapshot: SnapshotLike): Record<string, unknown> {
  const { generated: _g, files: _f, ref: _r, commit: _c, source: _s, ...rest } = snapshot;
  return rest;
}

export function sameContent(a: SnapshotLike, b: SnapshotLike): boolean {
  return JSON.stringify(stripVolatile(a)) === JSON.stringify(stripVolatile(b));
}

/** Order two dotted patch strings ("12.1.5"), -1/0/1. Missing/unparseable sorts lowest. */
export function comparePatch(a: string | null | undefined, b: string | null | undefined): number {
  const parts = (v: string | null | undefined): number[] =>
    String(v ?? '')
      .split('.')
      .map(Number)
      .filter(Number.isFinite);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

const buildOf = (snapshot: SnapshotLike): number => (Number.isFinite(snapshot.build) ? (snapshot.build as number) : -Infinity);

export interface GuardRefreshResult {
  patch: string | null;
  build: number | null;
  committedPatch: string | null;
  committedBuild: number | null;
  reverted: boolean;
  reason: 'older-patch' | 'older-build' | 'unchanged' | null;
}

/** Revert `path` unless the refresh is both newer and functionally different. */
export function guardRefresh(path: string, cwd = process.cwd(), against: string | null = null): GuardRefreshResult {
  const baseline = against
    ? readFileSync(resolve(cwd, against), 'utf8')
    : execSync(`git show HEAD:${path}`, { encoding: 'utf8', cwd, maxBuffer: 1 << 28 });
  const committed = JSON.parse(baseline) as SnapshotLike;
  const current = JSON.parse(readFileSync(resolve(cwd, path), 'utf8')) as SnapshotLike;
  const result = {
    patch: current.patch ?? null,
    build: current.build ?? null,
    committedPatch: committed.patch ?? null,
    committedBuild: committed.build ?? null,
  };
  const revert = (reason: 'older-patch' | 'older-build' | 'unchanged'): GuardRefreshResult => {
    if (against) copyFileSync(resolve(cwd, against), resolve(cwd, path));
    else execSync(`git checkout -- ${path}`, { cwd });
    return { ...result, reverted: true, reason };
  };

  const byPatch = comparePatch(current.patch, committed.patch);
  if (byPatch < 0) return revert('older-patch');
  if (byPatch === 0 && buildOf(current) < buildOf(committed)) return revert('older-build');
  if (sameContent(committed, current)) return revert('unchanged');
  return { ...result, reverted: false, reason: null };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let path = 'data/api-snapshot.json';
  let against: string | null = null;
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--against') against = args[++i] ?? null;
    else if (args[i].startsWith('--against=')) against = args[i].slice('--against='.length);
    else path = args[i];
  }
  const { reason, patch, build, committedPatch, committedBuild } = guardRefresh(path, process.cwd(), against);
  if (reason === 'older-patch') {
    console.log(
      `refresh is patch ${patch ?? 'unknown'}, behind the vendored ${committedPatch}; ` +
        'reverting until the ref catches up'
    );
  } else if (reason === 'older-build') {
    console.log(`refresh is ${patch} build ${build ?? 'unknown'}, behind the vendored build ${committedBuild}; reverting`);
  } else if (reason === 'unchanged') {
    console.log('snapshot API content unchanged; reverting');
  } else {
    console.log(`snapshot content changed at patch ${patch ?? 'unknown'}; leaving the refresh in place`);
  }
}
