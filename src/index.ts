// Public API and the lint driver that ties .toc discovery, analysis and reporting together.

import { readFileSync } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { relative, resolve, dirname, join } from 'node:path';
import { analyzeSource, analyzeAst, analyzeXml, parseLua } from './analyze.js';
import { autofixSource, buildUnifiedDiff, createSimVerifier, FIXABLE_RULES } from './autofix.js';
import { loadSnapshot } from './apidata.js';
import { loadProbeMatrix, applyProbeMatrix } from './probe-matrix.js';
import { joinTaint, solveSummaries } from './summaries.js';
import {
  findTocFilesDeep,
  parseToc,
  resolveTocFiles,
  collectLuaFiles,
  isRetailToc,
  isForeverOnly,
  mainlineInterface,
  toPosix,
  type ParsedToc,
  type ResolvedFile,
} from './toc.js';
import { DEFAULT_PATCH, patchForInterface } from './rules.js';
import { PACKAGE_ROOT } from './root.js';
import type { LuaChunk } from './lua-ast.js';
import type {
  AnalyzeOptions,
  ApiSnapshot,
  AutofixOptions,
  AutofixSummary,
  Finding,
  FunctionSummary,
  LintOptions,
  LintResult,
  Taint,
} from './types.js';

export { RULES, RULE_IDS, PATCHES, DEFAULT_PATCH, patchForInterface } from './rules.js';
export { analyzeSource, analyzeAst, analyzeXml, parseLua } from './analyze.js';
export { autofixSource, buildUnifiedDiff, createSimVerifier, FIXABLE_RULES } from './autofix.js';
export { loadSnapshot, refreshSnapshot, writeSnapshot, extractFile, buildIndex, SNAPSHOT_PATH } from './apidata.js';
export { loadProbeMatrix, parseProbeMatrix, summarizeProbeMatrix, applyProbeMatrix, PROBE_SCHEMA_VERSION } from './probe-matrix.js';
export { joinTaint, taintRank, solveSummaries } from './summaries.js';
export { format, formatStylish, formatJson, formatGithub, FORMATS } from './report.js';
export { parseToc, findTocFiles, findTocFilesDeep, isRetailToc, isForeverInterface, isForeverOnly } from './toc.js';
export { foreverHas, foreverClient, foreverSource } from './forever.js';
export { buildBaseline, applyBaseline, applyBaselineFile, readBaseline, writeBaseline } from './baseline.js';
export type * from './types.js';

export const VERSION: string = (
  JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')) as { version: string }
).version;

function errorCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code) : undefined;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

interface ParsedLuaFile {
  file: ResolvedFile;
  source: string;
  ast: LuaChunk;
}

type PreparedTarget =
  | { done: true; result: LintResult }
  | {
      done: false;
      result: LintResult;
      api: ApiSnapshot;
      analyzeOptions: AnalyzeOptions & {
        conditional: 'off' | 'warn' | 'error';
        disable: Set<string>;
        secretGuards: Set<string>;
        accessGuards: Set<string>;
        strict: boolean;
        patch: string;
        flavour: 'retail' | 'forever';
      };
      parsedFiles: ParsedLuaFile[];
      xmlFiles: ResolvedFile[];
      runtimeFields: Map<string, Taint>;
      fnSummaries: Map<string, FunctionSummary>;
      addonDir: string;
    };

async function prepareTarget(
  target: string,
  options: LintOptions = {},
  { ranges = false }: { ranges?: boolean } = {}
): Promise<PreparedTarget> {
  const cwd = options.cwd ?? process.cwd();
  const game = options.game ?? 'retail';
  const result: LintResult = {
    version: VERSION,
    target,
    game,
    patch: options.patch ?? DEFAULT_PATCH,
    flavour: 'retail',
    filesScanned: 0,
    findings: [],
    parseErrors: [],
    warningsBeforeLint: [],
    snapshot: { source: null, generated: null, functionCount: 0, secretReturnCount: 0, conditionalCount: 0 },
  };

  if (game === 'classic') {
    result.warningsBeforeLint.push('classic has no secret values; nothing to check');
    return { done: true, result };
  }

  let api = await loadSnapshot(options.snapshotPath);
  if (options.probeMatrix || options.probeMatrixPath) {
    const matrix =
      options.probeMatrix ?? (await loadProbeMatrix(resolve(cwd, options.probeMatrixPath!)));
    const applied = applyProbeMatrix(api, matrix);
    api = applied.api;
    result.probeMatrix = {
      path: options.probeMatrixPath ?? null,
      ...applied.summary,
    };
  }
  result.snapshot = {
    source: api.source,
    patch: api.patch ?? null,
    build: api.build ?? null,
    generated: api.generated,
    functionCount: api.functionCount,
    secretReturnCount: api.secretReturnCount,
    conditionalCount: api.conditionalCount ?? 0,
  };

  const abs = resolve(cwd, target);
  let info: Stats;
  try {
    info = await stat(abs);
  } catch {
    throw new Error(`no such file or directory: ${target}`);
  }

  let files: ResolvedFile[] = [];
  const xmlFiles: ResolvedFile[] = [];
  const interfaces: number[] = [];

  if (info.isFile() && abs.toLowerCase().endsWith('.toc')) {
    files = await filesFromToc(abs, result, cwd, xmlFiles, interfaces);
  } else if (info.isFile()) {
    if (!abs.toLowerCase().endsWith('.lua')) {
      throw new Error(`not a Lua or .toc file: ${target}`);
    }
    files = [{ relative: toPosix(relative(cwd, abs)) || abs, absolute: abs }];
  } else {
    const label = toPosix(relative(cwd, abs)) || abs;
    const allTocs = await findTocFilesDeep(abs);
    const parsed: ParsedToc[] = [];
    for (const path of allTocs) {
      try {
        parsed.push(await parseToc(path));
      } catch (err) {
        result.warningsBeforeLint.push(errorMessage(err));
      }
    }
    const retail = parsed.filter(isRetailToc);

    if (retail.length) {
      const seen = new Set<string>();
      for (const toc of retail) {
        for (const f of await filesFromToc(toc.path, result, cwd, xmlFiles, interfaces)) {
          if (seen.has(f.absolute)) continue;
          seen.add(f.absolute);
          files.push(f);
        }
      }
    } else if (parsed.length) {
      result.warningsBeforeLint.push(
        `${label}: found ${parsed.length} .toc file(s), none targeting retail; nothing to check`
      );
    } else {
      const found = await collectLuaFiles(abs);
      if (found.length) {
        result.warningsBeforeLint.push(
          `${label}: no .toc found, scanning every .lua instead; flavour cannot be determined`
        );
      } else {
        result.warningsBeforeLint.push(`no .toc and no .lua files found under ${label}`);
      }
      files = found.map((p) => ({ relative: toPosix(relative(cwd, p)) || p, absolute: p }));
    }
  }

  if (result.patch === 'auto') {
    const label = toPosix(relative(cwd, abs)) || abs;
    if (interfaces.length) {
      result.patch = patchForInterface(Math.max(...interfaces.map(mainlineInterface)));
    } else {
      result.patch = DEFAULT_PATCH;
      result.warningsBeforeLint.push(
        `${label}: no .toc Interface number to read, checking the ${DEFAULT_PATCH} surface`
      );
    }
  }

  result.flavour = isForeverOnly(interfaces) ? 'forever' : 'retail';

  const analyzeOptions = {
    conditional: options.conditional ?? 'off' as const,
    disable: new Set(options.disable ?? []),
    secretGuards: new Set(options.secretGuards ?? []),
    accessGuards: new Set(options.accessGuards ?? []),
    strict: options.strict === true,
    patch: result.patch,
    flavour: result.flavour,
  };

  const parsedFiles: ParsedLuaFile[] = [];
  for (const file of files) {
    let source: string;
    try {
      source = await readFile(file.absolute, 'utf8');
    } catch (err) {
      result.warningsBeforeLint.push(
        `skipped ${file.relative}: ${errorCode(err) === 'ENOENT' ? 'file disappeared' : errorMessage(err)}`
      );
      continue;
    }
    result.filesScanned += 1;
    const { ast, parseError } = parseLua(source.replace(/^\uFEFF/, ''), file.relative, { ranges });
    if (parseError || !ast) {
      if (parseError) result.parseErrors.push(parseError);
      continue;
    }
    parsedFiles.push({ file, source, ast });
  }

  const runtimeFields = new Map<string, Taint>();
  const fnSummaries = new Map<string, FunctionSummary>();
  if (parsedFiles.length > 1) {
    const pass1Widgets = new Map<string, string>();
    const pass1TopFields = new Map<string, Taint>();
    for (const { file, ast } of parsedFiles) {
      const p1 = analyzeAst(ast, file.relative, api, {
        ...analyzeOptions,
        summaryOnly: true,
        imports: pass1Widgets,
        importedFields: pass1TopFields,
      });
      for (const [path, kind] of p1.exports) pass1Widgets.set(path, kind);
      for (const [path, taint] of p1.fieldExports) {
        const joined = joinTaint(pass1TopFields.get(path), taint);
        if (joined) pass1TopFields.set(path, joined);
      }
      for (const [path, taint] of p1.runtimeFieldExports) {
        const joined = joinTaint(runtimeFields.get(path), taint);
        if (joined) runtimeFields.set(path, joined);
      }
      for (const [name, summary] of p1.fnExports) fnSummaries.set(name, summary);
    }
    solveSummaries(fnSummaries, runtimeFields);
  }

  return {
    done: false,
    result,
    api,
    analyzeOptions,
    parsedFiles,
    xmlFiles,
    runtimeFields,
    fnSummaries,
    addonDir: info.isDirectory() ? abs : dirname(abs),
  };
}

async function scanXmlFiles(
  xmlFiles: ResolvedFile[],
  analyzeOptions: AnalyzeOptions,
  result: LintResult
): Promise<void> {
  for (const file of xmlFiles) {
    let source: string;
    try {
      source = await readFile(file.absolute, 'utf8');
    } catch {
      continue;
    }
    result.findings.push(...analyzeXml(source.replace(/^\uFEFF/, ''), file.relative, analyzeOptions));
  }
}

/** Lint an addon directory or a single .lua/.toc file. */
export async function lint(target: string, options: LintOptions = {}): Promise<LintResult> {
  const prep = await prepareTarget(target, options);
  if (prep.done) return prep.result;
  const { result, api, analyzeOptions, parsedFiles, xmlFiles, runtimeFields, fnSummaries } = prep;

  const widgets = new Map<string, string>();
  const topFields = new Map<string, Taint>();
  for (const { file, ast } of parsedFiles) {
    const { findings, exports, fieldExports } = analyzeAst(ast, file.relative, api, {
      ...analyzeOptions,
      imports: widgets,
      importedFields: topFields,
      runtimeFields,
      importedFns: fnSummaries,
    });
    result.findings.push(...findings);
    for (const [path, kind] of exports) widgets.set(path, kind);
    for (const [path, taint] of fieldExports) {
      const joined = joinTaint(topFields.get(path), taint);
      if (joined) topFields.set(path, joined);
    }
  }

  await scanXmlFiles(xmlFiles, analyzeOptions, result);
  result.findings.sort(byLocation);
  return result;
}

/**
 * Synthesize, verify in a closed loop, and optionally write autofixes for a target.
 * Never writes unverified edits; when `options.dryRun` is true, no files are modified.
 */
export async function autofix(target: string, options: AutofixOptions = {}): Promise<LintResult> {
  const dryRun = options.dryRun === true;
  const prep = await prepareTarget(target, options, { ranges: true });
  if (prep.done) {
    prep.result.autofix = {
      dryRun,
      appliedCount: 0,
      rejectedCount: 0,
      skippedCount: 0,
      filesChanged: 0,
      filesWritten: 0,
      files: [],
    };
    return prep.result;
  }
  const { result, api, analyzeOptions, parsedFiles, xmlFiles, runtimeFields, fnSummaries, addonDir } = prep;

  let verifyHarness = options.verifyHarness ?? null;
  if (!verifyHarness && options.simPath) {
    verifyHarness = createSimVerifier({ simPath: options.simPath, addonDir });
  }

  const widgets = new Map<string, string>();
  const topFields = new Map<string, Taint>();
  const afSummary: AutofixSummary = {
    dryRun,
    appliedCount: 0,
    rejectedCount: 0,
    skippedCount: 0,
    filesChanged: 0,
    filesWritten: 0,
    files: [],
  };

  for (const { file, source } of parsedFiles) {
    const fixed = await autofixSource(source, file.relative, api, {
      ...analyzeOptions,
      imports: widgets,
      importedFields: topFields,
      runtimeFields,
      importedFns: fnSummaries,
      verifyHarness,
      absolutePath: file.absolute,
      synthesizer: options.synthesizer ?? null,
    });
    if (!dryRun && fixed.changed && fixed.applied.length > 0) {
      await writeFile(file.absolute, fixed.patchedSource, 'utf8');
      fixed.written = true;
      afSummary.filesWritten += 1;
    }
    if (fixed.changed) afSummary.filesChanged += 1;
    afSummary.appliedCount += fixed.applied.length;
    afSummary.rejectedCount += fixed.rejected.length;
    afSummary.skippedCount += fixed.skipped.length;
    if (fixed.changed || fixed.applied.length || fixed.rejected.length || fixed.skipped.length) {
      afSummary.files.push({
        file: fixed.file,
        changed: fixed.changed,
        written: fixed.written,
        beforeCount: fixed.beforeCount,
        afterCount: fixed.afterCount,
        applied: fixed.applied,
        rejected: fixed.rejected,
        skipped: fixed.skipped,
        diff: fixed.diff,
      });
    }
    result.findings.push(...fixed.findings);
    for (const [path, kind] of fixed.exports) widgets.set(path, kind);
    for (const [path, taint] of fixed.fieldExports) {
      const joined = joinTaint(topFields.get(path), taint);
      if (joined) topFields.set(path, joined);
    }
  }

  await scanXmlFiles(xmlFiles, analyzeOptions, result);
  result.findings.sort(byLocation);
  result.autofix = afSummary;
  return result;
}

/** Order findings the way both reporters and both entrypoints present them. */
export function byLocation(a: Finding, b: Finding): number {
  return (
    a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column || a.ruleId.localeCompare(b.ruleId)
  );
}

async function runOnPaths<TOpts extends LintOptions>(
  paths: string[],
  options: TOpts,
  runner: (target: string, opts: TOpts) => Promise<LintResult>
): Promise<LintResult> {
  const merged: LintResult = {
    version: VERSION,
    patch: options.patch ?? DEFAULT_PATCH,
    flavour: 'retail',
    filesScanned: 0,
    findings: [],
    parseErrors: [],
    warningsBeforeLint: [],
    snapshot: {},
  };
  for (const target of paths) {
    const result = await runner(target, options);
    merged.patch = result.patch;
    merged.flavour = result.flavour;
    merged.snapshot = result.snapshot;
    if (result.probeMatrix) merged.probeMatrix = result.probeMatrix;
    merged.filesScanned += result.filesScanned;
    merged.findings.push(...result.findings);
    merged.parseErrors.push(...result.parseErrors);
    merged.warningsBeforeLint.push(...result.warningsBeforeLint);
    if (result.autofix) {
      if (!merged.autofix) {
        merged.autofix = {
          dryRun: result.autofix.dryRun,
          appliedCount: 0,
          rejectedCount: 0,
          skippedCount: 0,
          filesChanged: 0,
          filesWritten: 0,
          files: [],
        };
      }
      merged.autofix.appliedCount += result.autofix.appliedCount;
      merged.autofix.rejectedCount += result.autofix.rejectedCount;
      merged.autofix.skippedCount += result.autofix.skippedCount;
      merged.autofix.filesChanged += result.autofix.filesChanged;
      merged.autofix.filesWritten += result.autofix.filesWritten;
      merged.autofix.files.push(...result.autofix.files);
    }
  }
  merged.findings.sort(byLocation);
  return merged;
}

/** Lint several targets and merge them into one result. Shared by the CLI and the Action. */
export async function lintPaths(paths: string[], options: LintOptions = {}): Promise<LintResult> {
  return runOnPaths(paths, options, lint);
}

/** Autofix several targets and merge them into one result. */
export async function autofixPaths(paths: string[], options: AutofixOptions = {}): Promise<LintResult> {
  return runOnPaths(paths, options, autofix);
}

async function filesFromToc(
  tocPath: string,
  result: LintResult,
  cwd: string,
  xmlFiles: ResolvedFile[] = [],
  interfaces: number[] = []
): Promise<ResolvedFile[]> {
  const toc = await parseToc(tocPath);
  interfaces.push(...toc.interface.map(Number).filter((n) => Number.isFinite(n)));
  const { resolved, missing, xml } = await resolveTocFiles(toc);
  const seenXml = new Set(xmlFiles.map((f) => f.absolute));
  for (const absolute of xml || []) {
    if (seenXml.has(absolute)) continue;
    xmlFiles.push({ relative: toPosix(relative(cwd, absolute)) || absolute, absolute });
  }
  const tocLabel = toPosix(relative(cwd, tocPath)) || tocPath;
  for (const m of missing) {
    result.warningsBeforeLint.push(`${tocLabel}: listed file not found on disk: ${m}`);
  }
  if (!resolved.length && !missing.length) {
    result.warningsBeforeLint.push(`${tocLabel}: lists no .lua files`);
  }
  return resolved.map((f) => ({
    relative: toPosix(relative(cwd, f.absolute)) || f.absolute,
    absolute: f.absolute,
  }));
}
