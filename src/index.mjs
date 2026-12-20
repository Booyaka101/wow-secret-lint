// Public API and the lint driver that ties .toc discovery, analysis and reporting together.

import { readFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { relative, resolve, dirname } from 'node:path';
import { analyzeSource, analyzeAst, analyzeXml, parseLua } from './analyze.mjs';
import { loadSnapshot } from './apidata.mjs';
import { loadProbeMatrix, applyProbeMatrix } from './probe-matrix.mjs';
import { joinTaint, solveSummaries } from './summaries.mjs';
import { findTocFilesDeep, parseToc, resolveTocFiles, collectLuaFiles, isRetailToc, isForeverOnly, mainlineInterface, toPosix } from './toc.mjs';
import { DEFAULT_PATCH, patchForInterface } from './rules.mjs';

export { RULES, RULE_IDS, PATCHES, DEFAULT_PATCH, patchForInterface } from './rules.mjs';
export { analyzeSource, analyzeAst, analyzeXml, parseLua } from './analyze.mjs';
export { loadSnapshot, refreshSnapshot, writeSnapshot, extractFile, buildIndex, SNAPSHOT_PATH } from './apidata.mjs';
export { loadProbeMatrix, parseProbeMatrix, summarizeProbeMatrix, applyProbeMatrix, PROBE_SCHEMA_VERSION } from './probe-matrix.mjs';
export { joinTaint, taintRank, solveSummaries } from './summaries.mjs';
export { format, formatStylish, formatJson, formatGithub, FORMATS } from './report.mjs';
export { parseToc, findTocFiles, findTocFilesDeep, isRetailToc, isForeverInterface, isForeverOnly } from './toc.mjs';
export { foreverHas, foreverClient, foreverSource } from './forever.mjs';
export { buildBaseline, applyBaseline, applyBaselineFile, readBaseline, writeBaseline } from './baseline.mjs';

export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

/**
 * Lint an addon directory or a single .lua/.toc file.
 *
 * @param {string} target       path to an addon folder, a .toc, or a .lua file
 * @param {object} options
 * @param {'retail'|'classic'} options.game
 * @param {'12.0'|'12.1'|'12.1.5'|'12.1.7'|'auto'} options.patch  which patch surface the built-in rules check
 *   (default 12.1.7; 'auto' reads the addon's own .toc Interface number)
 * @param {'warn'|'error'|'off'} options.conditional  how to treat conditionally secret APIs
 * @param {string[]} options.disable  rule ids to silence
 * @param {string[]} options.secretGuards  extra is-secret wrapper names, e.g. IsSecret
 * @param {string[]} options.accessGuards  extra can-access wrapper names
 * @param {boolean} options.strict  raise SecretReturns findings from warning to error
 * @param {string} options.snapshotPath
 * @param {string} options.cwd  paths in the report are made relative to this
 */
export async function lint(target, options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const game = options.game ?? 'retail';
  const result = {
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
    return result;
  }

  let api = await loadSnapshot(options.snapshotPath);
  if (options.probeMatrix || options.probeMatrixPath) {
    const matrix = options.probeMatrix ?? (await loadProbeMatrix(resolve(cwd, options.probeMatrixPath)));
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
  let info;
  try {
    info = await stat(abs);
  } catch {
    throw new Error(`no such file or directory: ${target}`);
  }

  /** @type {{relative: string, absolute: string}[]} */
  let files = [];

  /** @type {{relative: string, absolute: string}[]} */
  const xmlFiles = [];

  /** Interface numbers the addon declares, for --patch=auto. */
  const interfaces = [];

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
    const parsed = [];
    for (const path of allTocs) {
      try {
        parsed.push(await parseToc(path));
      } catch (err) {
        result.warningsBeforeLint.push(err.message);
      }
    }
    const retail = parsed.filter(isRetailToc);

    if (retail.length) {
      const seen = new Set();
      for (const toc of retail) {
        for (const f of await filesFromToc(toc.path, result, cwd, xmlFiles, interfaces)) {
          if (seen.has(f.absolute)) continue;
          seen.add(f.absolute);
          files.push(f);
        }
      }
    } else if (parsed.length) {
      // Every .toc targets a Classic flavour, which has no secret values. Walking the Lua
      // anyway would report findings against code that never runs on retail.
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
    conditional: options.conditional ?? 'off',
    disable: new Set(options.disable ?? []),
    secretGuards: new Set(options.secretGuards ?? []),
    accessGuards: new Set(options.accessGuards ?? []),
    strict: options.strict === true,
    patch: result.patch,
    flavour: result.flavour,
  };

  // Parse each file once in .toc load order, then run a 2-pass cross-file analysis:
  //   Pass 1 extracts cross-file field/global taints and function summaries (returns,
  //     param-to-return flows, and param sink/escape effects) and solves them to a
  //     bounded lattice fixpoint.
  //   Pass 2 runs full diagnostics in .toc load order using both incremental load-order
  //     widgets/top-level fields and converged addon-wide function/runtime summaries.
  const parsedFiles = [];
  for (const file of files) {
    let source;
    try {
      source = await readFile(file.absolute, 'utf8');
    } catch (err) {
      result.warningsBeforeLint.push(`skipped ${file.relative}: ${err.code === 'ENOENT' ? 'file disappeared' : err.message}`);
      continue;
    }
    result.filesScanned += 1;
    const { ast, parseError } = parseLua(source.replace(/^\uFEFF/, ''), file.relative);
    if (parseError) {
      result.parseErrors.push(parseError);
      continue;
    }
    parsedFiles.push({ file, ast });
  }

  const runtimeFields = new Map();
  const fnSummaries = new Map();
  if (parsedFiles.length > 1) {
    const pass1Widgets = new Map();
    const pass1TopFields = new Map();
    for (const { file, ast } of parsedFiles) {
      const p1 = analyzeAst(ast, file.relative, api, {
        ...analyzeOptions,
        summaryOnly: true,
        imports: pass1Widgets,
        importedFields: pass1TopFields,
      });
      for (const [path, kind] of p1.exports) pass1Widgets.set(path, kind);
      for (const [path, taint] of p1.fieldExports) {
        pass1TopFields.set(path, joinTaint(pass1TopFields.get(path), taint));
      }
      for (const [path, taint] of p1.runtimeFieldExports) {
        runtimeFields.set(path, joinTaint(runtimeFields.get(path), taint));
      }
      for (const [name, summary] of p1.fnExports) fnSummaries.set(name, summary);
    }
    solveSummaries(fnSummaries, runtimeFields);
  }

  const widgets = new Map();
  const topFields = new Map();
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
      topFields.set(path, joinTaint(topFields.get(path), taint));
    }
  }

  for (const file of xmlFiles) {
    let source;
    try {
      source = await readFile(file.absolute, 'utf8');
    } catch {
      continue; // a missing .xml is already reported by .toc resolution
    }
    result.findings.push(...analyzeXml(source.replace(/^﻿/, ''), file.relative, analyzeOptions));
  }

  result.findings.sort(byLocation);
  return result;
}

/** Order findings the way both reporters and both entrypoints present them. */
export function byLocation(a, b) {
  return (
    a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column || a.ruleId.localeCompare(b.ruleId)
  );
}

/** Lint several targets and merge them into one result. Shared by the CLI and the Action. */
export async function lintPaths(paths, options = {}) {
  const merged = {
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
    const result = await lint(target, options);
    merged.patch = result.patch;
    merged.flavour = result.flavour;
    merged.snapshot = result.snapshot;
    if (result.probeMatrix) merged.probeMatrix = result.probeMatrix;
    merged.filesScanned += result.filesScanned;
    merged.findings.push(...result.findings);
    merged.parseErrors.push(...result.parseErrors);
    merged.warningsBeforeLint.push(...result.warningsBeforeLint);
  }
  merged.findings.sort(byLocation);
  return merged;
}

async function filesFromToc(tocPath, result, cwd, xmlFiles = [], interfaces = []) {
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
