import type { FormatKind, LintResult } from './types.js';
export declare const FORMATS: readonly FormatKind[];
export declare function counts(result: Pick<LintResult, 'findings'>): {
    errors: number;
    warnings: number;
};
export declare function formatStylish(result: LintResult): string;
export declare function formatJson(result: LintResult): string;
/** GitHub Actions workflow-command annotations. */
export declare function formatGithub(result: LintResult): string;
export declare function format(result: LintResult, kind: string): string;
