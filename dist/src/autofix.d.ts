import type { AnalyzeOptions, ApiSnapshot, AutofixApplied, AutofixRejected, AutofixSkipped, CustomSynthesizer, Finding, ParseError, RuleId, Taint, VerifyHarness } from './types.js';
/** High-confidence taint rules that can be resolved by issecretvalue() or C_CurveUtil. */
export declare const FIXABLE_RULES: Set<RuleId>;
export interface CreateSimVerifierOptions {
    simPath: string;
    addonDir: string;
    extraArgs?: string[];
    timeoutMs?: number;
}
/** Create a closed-loop harness verifier backed by `wow-addon-sim`. */
export declare function createSimVerifier({ simPath, addonDir, extraArgs, timeoutMs, }: CreateSimVerifierOptions): VerifyHarness;
/** Build a compact unified diff between `before` and `after` (returns '' when equal). */
export declare function buildUnifiedDiff(filePath: string, before: string, after: string, context?: number): string;
export interface AutofixSourceOptions extends AnalyzeOptions {
    verifyHarness?: VerifyHarness | null;
    absolutePath?: string | null;
    synthesizer?: CustomSynthesizer | null;
}
export interface AutofixSourceResult {
    file: string;
    originalSource: string;
    patchedSource: string;
    changed: boolean;
    written: boolean;
    beforeCount: number;
    afterCount: number;
    applied: AutofixApplied[];
    rejected: AutofixRejected[];
    skipped: AutofixSkipped[];
    findings: Finding[];
    parseError: ParseError | null;
    exports: Array<[string, string]>;
    fieldExports: Array<[string, Taint]>;
    diff: string;
}
/**
 * Synthesize and verify autofixes for a single Lua source string.
 */
export declare function autofixSource(source: string, filePath: string, api: ApiSnapshot, options?: AutofixSourceOptions): Promise<AutofixSourceResult>;
