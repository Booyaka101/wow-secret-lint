// GitHub Action entrypoint. Runs the linter in-process against the checked-out workspace
// and writes annotations plus a job summary. No install step, so src/ resolves luaparse
// from vendor/ (see src/luaparse.ts).

import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { lintPaths, VERSION } from '../src/index.js';
import { format, FORMATS, counts } from '../src/report.js';
import { RULE_IDS, PATCHES, DEFAULT_PATCH, patchList } from '../src/rules.js';
import { applyBaselineFile } from '../src/baseline.js';
import { errorMessage } from '../src/errors.js';
import { PACKAGE_ROOT } from '../src/root.js';
import type { ConditionalMode, GameMode, LintOptions, LintResult } from '../src/types.js';

function input(name: string, fallback = ''): string {
  const key = `INPUT_${name.toUpperCase().replace(/ /g, '_')}`;
  const v = process.env[key];
  return v === undefined || v === '' ? fallback : v;
}

function splitArgs(raw: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

async function setOutput(name: string, value: string | number): Promise<void> {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  await appendFile(file, `${name}=${value}\n`, 'utf8');
}

async function summary(markdown: string): Promise<void> {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!file) return;
  await appendFile(file, markdown, 'utf8');
}

function fail(message: string): never {
  process.stdout.write(`::error::${message.replace(/\r?\n/g, '%0A')}\n`);
  process.exit(2);
}

const paths = splitArgs(input('path', '.'));
const extra = splitArgs(input('args', ''));
const fmt = input('format', 'github');
let baselinePath = input('baseline', '');

if (!(FORMATS as readonly string[]).includes(fmt)) {
  fail(`unknown format "${fmt}" (expected one of: ${FORMATS.join(', ')})`);
}

const options: Omit<LintOptions, 'conditional' | 'game'> & {
  conditional: string;
  strict: boolean;
  disable: string[];
  secretGuards: string[];
  accessGuards: string[];
  game: string;
  patch: string;
} = {
  conditional: 'off',
  strict: false,
  disable: [],
  secretGuards: [],
  accessGuards: [],
  game: 'retail',
  patch: input('patch', DEFAULT_PATCH),
};
let maxWarnings = Infinity;

for (let i = 0; i < extra.length; i++) {
  const a = extra[i];
  const eq = a.indexOf('=');
  const key = eq === -1 ? a : a.slice(0, eq);
  const val = (): string => {
    if (eq !== -1) return a.slice(eq + 1);
    i += 1;
    const next = extra[i];
    if (next === undefined) fail(`${key} needs a value`);
    return next;
  };
  switch (key) {
    case '--strict':
      options.strict = true;
      if (eq !== -1) fail('--strict takes no value');
      break;
    case '--conditional':
      options.conditional = val();
      break;
    case '--game':
      options.game = val();
      break;
    case '--patch':
      options.patch = val();
      break;
    case '--disable':
      options.disable.push(...val().split(',').map((s) => s.trim()).filter(Boolean));
      break;
    case '--secret-guard':
      options.secretGuards.push(...val().split(',').map((s) => s.trim()).filter(Boolean));
      break;
    case '--access-guard':
      options.accessGuards.push(...val().split(',').map((s) => s.trim()).filter(Boolean));
      break;
    case '--max-warnings': {
      const raw = val().trim();
      maxWarnings = raw === '' ? Number.NaN : Number(raw);
      break;
    }
    case '--snapshot':
      options.snapshotPath = val();
      break;
    case '--baseline':
      baselinePath = val();
      break;
    default:
      fail(`unknown value in "args": ${key}`);
  }
}

if (!['off', 'warn', 'error'].includes(options.conditional)) {
  fail(`unknown --conditional "${options.conditional}" (expected off, warn or error)`);
}
if (!['retail', 'classic'].includes(options.game)) {
  fail(`unknown --game "${options.game}" (expected retail or classic)`);
}
if (options.patch !== 'auto' && !(PATCHES as readonly string[]).includes(options.patch)) {
  fail(`unknown patch "${options.patch}" (expected ${patchList()}, or auto)`);
}
for (const id of options.disable) {
  if (!(RULE_IDS as readonly string[]).includes(id)) fail(`unknown rule id "${id}" in --disable`);
}
if (Number.isNaN(maxWarnings)) fail('--max-warnings needs a number');

if (options.game === 'classic') {
  process.stdout.write('::notice::classic has no secret values; nothing to check\n');
  await setOutput('errors', 0);
  await setOutput('warnings', 0);
  process.exit(0);
}

options.snapshotPath ??= join(PACKAGE_ROOT, 'data', 'api-snapshot.json');

const lintOpts: LintOptions = {
  ...options,
  conditional: options.conditional as ConditionalMode,
  game: options.game as GameMode,
};

let merged: LintResult;
try {
  merged = await lintPaths(paths, lintOpts);
} catch (err) {
  fail(errorMessage(err));
}

if (baselinePath) await applyBaselineFile(merged, baselinePath).catch((err) => fail(errorMessage(err)));

process.stdout.write(format(merged, fmt) + '\n');

const { errors, warnings } = counts(merged);
await setOutput('errors', errors);
await setOutput('warnings', warnings);

const rows = merged.findings
  .slice(0, 50)
  .map((f) => `| \`${f.file}:${f.line}:${f.column}\` | ${f.severity} | ${f.ruleId} | ${f.message.replace(/\|/g, '\\|')} |`)
  .join('\n');

await summary(
  `## wow-secret-lint ${VERSION}\n\n` +
    `${merged.filesScanned} Lua file(s) scanned on the ${merged.patch} surface against ${merged.snapshot.functionCount ?? 0} documented APIs ` +
    `(${merged.snapshot.secretReturnCount ?? 0} with \`SecretReturns=true\`).\n\n` +
    `**${errors} error(s), ${warnings} warning(s)**` +
    (merged.parseErrors.length ? `, ${merged.parseErrors.length} parse error(s)` : '') +
    (merged.baseline ? `, ${merged.baseline.suppressed} suppressed by baseline` : '') +
    '\n\n' +
    (rows
      ? `| Location | Severity | Rule | Message |\n| --- | --- | --- | --- |\n${rows}\n` +
        (merged.findings.length > 50 ? `\n_${merged.findings.length - 50} more not shown._\n` : '')
      : '_No findings._\n')
);

if (merged.parseErrors.length) process.exit(2);
if (errors > 0) process.exit(1);
if (warnings > maxWarnings) process.exit(1);
process.exit(0);
