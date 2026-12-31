import type { AutofixOptions, Finding, LintOptions, LintResult } from './types.js';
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
export declare const VERSION: string;
/** Lint an addon directory or a single .lua/.toc file. */
export declare function lint(target: string, options?: LintOptions): Promise<LintResult>;
/**
 * Synthesize, verify in a closed loop, and optionally write autofixes for a target.
 * Never writes unverified edits; when `options.dryRun` is true, no files are modified.
 */
export declare function autofix(target: string, options?: AutofixOptions): Promise<LintResult>;
/** Order findings the way both reporters and both entrypoints present them. */
export declare function byLocation(a: Finding, b: Finding): number;
/** Lint several targets and merge them into one result. Shared by the CLI and the Action. */
export declare function lintPaths(paths: string[], options?: LintOptions): Promise<LintResult>;
/** Autofix several targets and merge them into one result. */
export declare function autofixPaths(paths: string[], options?: AutofixOptions): Promise<LintResult>;
