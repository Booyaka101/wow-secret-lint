// Three reporters: stylish (human), json (machine), github (workflow annotations).

import { RULES } from './rules.js';
import type { AutofixSummary, BaselineSummary, FormatKind, LintResult } from './types.js';

export const FORMATS: readonly FormatKind[] = ['stylish', 'json', 'github'];

function pad(s: string, n: number): string {
  return s.length >= n ? s : s + ' '.repeat(n - s.length);
}

export function counts(result: Pick<LintResult, 'findings'>): { errors: number; warnings: number } {
  let errors = 0;
  let warnings = 0;
  for (const f of result.findings) {
    if (f.severity === 'error') errors += 1;
    else warnings += 1;
  }
  return { errors, warnings };
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function describeBaseline(b: BaselineSummary): string {
  const stale = b.stale ? `; ${b.stale} baseline ${b.stale === 1 ? 'entry' : 'entries'} no longer match, re-record with --write-baseline` : '';
  return `${plural(b.suppressed, 'finding')} suppressed by baseline ${b.path}${stale}`;
}

function describeAutofix(af: AutofixSummary): string {
  const mode = af.dryRun ? 'dry-run' : 'applied';
  const fixes = `${af.appliedCount} verified ${af.appliedCount === 1 ? 'fix' : 'fixes'}`;
  const parts = [`autofix (${mode}): ${fixes} across ${plural(af.filesChanged, 'file')}`];
  if (!af.dryRun && af.filesWritten !== af.filesChanged) parts.push(`${plural(af.filesWritten, 'file')} written`);
  if (af.rejectedCount) parts.push(`${af.rejectedCount} rejected by verification`);
  if (af.skippedCount) parts.push(`${af.skippedCount} not auto-fixable`);
  return parts.join(', ');
}

export function formatStylish(result: LintResult): string {
  const lines: string[] = [];
  for (const w of result.warningsBeforeLint) lines.push(w);

  for (const pe of result.parseErrors) {
    lines.push(`${pe.file}:${pe.line}:${pe.column}  parse error  ${pe.message}`);
  }

  const rows = result.findings.map((f) => [
    `${f.file}:${f.line}:${f.column}`,
    f.severity,
    f.ruleId,
    f.message,
  ]);
  const w0 = Math.max(0, ...rows.map((r) => r[0].length));
  const w1 = Math.max(0, ...rows.map((r) => r[1].length));
  for (const r of rows) lines.push(`${pad(r[0], w0)}  ${pad(r[1], w1)}  ${r[2]}  ${r[3]}`);

  if (result.autofix) {
    lines.push(describeAutofix(result.autofix));
    for (const file of result.autofix.files || []) {
      for (const r of file.rejected || []) {
        lines.push(`${file.file}:${r.line}:${r.column}  rejected  ${r.ruleId}  ${r.strategy}: ${r.reason} (${r.detail})`);
      }
      if (result.autofix.dryRun && file.diff) {
        lines.push(file.diff);
      }
    }
  }

  if (result.baseline) lines.push(describeBaseline(result.baseline));

  const { errors, warnings } = counts(result);
  if (result.parseErrors.length) {
    lines.push(`${plural(result.parseErrors.length, 'parse error')}, ${plural(errors, 'error')}, ${plural(warnings, 'warning')}`);
  } else {
    lines.push(`${plural(errors, 'error')}, ${plural(warnings, 'warning')}`);
  }
  return lines.join('\n');
}

export function formatJson(result: LintResult): string {
  const { errors, warnings } = counts(result);
  return JSON.stringify(
    {
      version: result.version,
      patch: result.patch,
      flavour: result.flavour ?? 'retail',
      snapshot: {
        source: result.snapshot.source,
        patch: result.snapshot.patch ?? null,
        build: result.snapshot.build ?? null,
        generated: result.snapshot.generated,
        functionCount: result.snapshot.functionCount,
        secretReturnCount: result.snapshot.secretReturnCount,
        conditionalCount: result.snapshot.conditionalCount,
      },
      filesScanned: result.filesScanned,
      findings: result.findings,
      parseErrors: result.parseErrors,
      warnings: result.warningsBeforeLint,
      ...(result.baseline ? { baseline: result.baseline } : {}),
      ...(result.autofix ? { autofix: result.autofix } : {}),
      summary: { errors, warnings, parseErrors: result.parseErrors.length },
    },
    null,
    2
  );
}

/** GitHub Actions workflow-command annotations. */
export function formatGithub(result: LintResult): string {
  const lines: string[] = [];
  const esc = (s: unknown): string =>
    String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A').replace(/:/g, '%3A').replace(/,/g, '%2C');
  for (const w of result.warningsBeforeLint) lines.push(`::warning::${esc(w)}`);
  for (const pe of result.parseErrors) {
    lines.push(`::error file=${pe.file},line=${pe.line},col=${pe.column}::${esc(`parse error: ${pe.message}`)}`);
  }
  for (const f of result.findings) {
    const level = f.severity === 'error' ? 'error' : 'warning';
    lines.push(
      `::${level} file=${f.file},line=${f.line},col=${f.column},title=${esc(`${f.ruleId} ${RULES[f.ruleId].summary}`)}::${esc(`${f.ruleId}: ${f.message}`)}`
    );
  }
  if (result.autofix) lines.push(`::notice::${esc(describeAutofix(result.autofix))}`);
  if (result.baseline) lines.push(`::notice::${esc(describeBaseline(result.baseline))}`);
  const { errors, warnings } = counts(result);
  lines.push(`::notice::${plural(errors, 'error')}, ${plural(warnings, 'warning')} from wow-secret-lint`);
  return lines.join('\n');
}

export function format(result: LintResult, kind: string): string {
  switch (kind) {
    case 'json':
      return formatJson(result);
    case 'github':
      return formatGithub(result);
    case 'stylish':
      return formatStylish(result);
    default:
      throw new Error(`unknown format "${kind}" (expected one of: ${FORMATS.join(', ')})`);
  }
}
