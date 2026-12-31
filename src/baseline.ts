// A recorded set of findings to lint against, so an addon with a long backlog can gate CI on
// new findings only.
//
// Entries are keyed on file, rule and message rather than on line and column, because lines
// move when code above them changes. Each key carries a count so a file with two identical
// findings that grows a third reports the third.

import { readFile, writeFile } from 'node:fs/promises';
import type { BaselineEntry, BaselineFile, Finding, LintResult } from './types.js';

export const BASELINE_VERSION = 1;

function keyOf(f: Pick<BaselineEntry, 'file' | 'ruleId' | 'message'>): string {
  return `${f.file}\0${f.ruleId}\0${f.message}`;
}

function errorCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code) : undefined;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The on-disk shape of a baseline for `result`, sorted so two recordings diff cleanly. */
export function buildBaseline(result: Pick<LintResult, 'findings' | 'patch'>): BaselineFile {
  const counts = new Map<string, BaselineEntry>();
  for (const f of result.findings) {
    const k = keyOf(f);
    const cur = counts.get(k);
    if (cur) cur.count += 1;
    else counts.set(k, { file: f.file, ruleId: f.ruleId, message: f.message, count: 1 });
  }
  const entries = [...counts.values()].sort(
    (a, b) => a.file.localeCompare(b.file) || a.ruleId.localeCompare(b.ruleId) || a.message.localeCompare(b.message)
  );
  return {
    tool: 'wow-secret-lint',
    version: BASELINE_VERSION,
    generated: new Date().toISOString(),
    patch: result.patch,
    entries,
  };
}

export interface AppliedBaselineResult {
  findings: Finding[];
  suppressed: number;
  stale: number;
}

/**
 * Drop every finding the baseline accounts for. Returns the surviving findings plus how many
 * were suppressed and how many baseline entries matched nothing.
 */
export function applyBaseline(findings: Finding[], baseline: Pick<BaselineFile, 'entries'>): AppliedBaselineResult {
  const remaining = new Map<string, number>();
  for (const e of baseline.entries) remaining.set(keyOf(e), e.count);
  const kept: Finding[] = [];
  let suppressed = 0;
  for (const f of findings) {
    const k = keyOf(f);
    const left = remaining.get(k) ?? 0;
    if (left > 0) {
      remaining.set(k, left - 1);
      suppressed += 1;
    } else {
      kept.push(f);
    }
  }
  let stale = 0;
  for (const left of remaining.values()) if (left > 0) stale += 1;
  return { findings: kept, suppressed, stale };
}

export async function readBaseline(path: string): Promise<BaselineFile> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    if (errorCode(err) === 'ENOENT') {
      throw new Error(`baseline file not found: ${path}. Record one with --write-baseline=${path}`);
    }
    throw new Error(`cannot read baseline ${path}: ${errorMessage(err)}`);
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(`baseline ${path} is not valid JSON: ${errorMessage(err)}`);
  }
  const obj = data as Partial<BaselineFile> | null;
  if (!obj || obj.tool !== 'wow-secret-lint' || !Array.isArray(obj.entries)) {
    throw new Error(`baseline ${path} is not a wow-secret-lint baseline (expected "tool" and "entries")`);
  }
  if (obj.version !== BASELINE_VERSION) {
    throw new Error(
      `baseline ${path} is version ${obj.version}; this release reads version ${BASELINE_VERSION}. Re-record it with --write-baseline`
    );
  }
  for (const [i, e] of obj.entries.entries()) {
    if (!e || typeof e.file !== 'string' || typeof e.ruleId !== 'string' || typeof e.message !== 'string') {
      throw new Error(`baseline ${path}: entry ${i} is missing file, ruleId or message`);
    }
    if (!Number.isInteger(e.count) || e.count < 1) {
      throw new Error(`baseline ${path}: entry ${i} has no positive integer count`);
    }
  }
  return obj as BaselineFile;
}

/**
 * Read the baseline at `path` and fold it into a lint result: matched findings are dropped and
 * `result.baseline` records what happened. Shared by the CLI and the Action.
 */
export async function applyBaselineFile(result: LintResult, path: string): Promise<LintResult> {
  const baseline = await readBaseline(path);
  const { findings, suppressed, stale } = applyBaseline(result.findings, baseline);
  result.findings = findings;
  result.baseline = { path, suppressed, stale };
  return result;
}

export async function writeBaseline(path: string, result: Pick<LintResult, 'findings' | 'patch'>): Promise<BaselineFile> {
  const baseline = buildBaseline(result);
  await writeFile(path, JSON.stringify(baseline, null, 2) + '\n', 'utf8');
  return baseline;
}
