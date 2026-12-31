import type { BaselineFile, Finding, LintResult } from './types.js';
export declare const BASELINE_VERSION = 1;
/** The on-disk shape of a baseline for `result`, sorted so two recordings diff cleanly. */
export declare function buildBaseline(result: Pick<LintResult, 'findings' | 'patch'>): BaselineFile;
export interface AppliedBaselineResult {
    findings: Finding[];
    suppressed: number;
    stale: number;
}
/**
 * Drop every finding the baseline accounts for. Returns the surviving findings plus how many
 * were suppressed and how many baseline entries matched nothing.
 */
export declare function applyBaseline(findings: Finding[], baseline: Pick<BaselineFile, 'entries'>): AppliedBaselineResult;
export declare function readBaseline(path: string): Promise<BaselineFile>;
/**
 * Read the baseline at `path` and fold it into a lint result: matched findings are dropped and
 * `result.baseline` records what happened. Shared by the CLI and the Action.
 */
export declare function applyBaselineFile(result: LintResult, path: string): Promise<LintResult>;
export declare function writeBaseline(path: string, result: Pick<LintResult, 'findings' | 'patch'>): Promise<BaselineFile>;
