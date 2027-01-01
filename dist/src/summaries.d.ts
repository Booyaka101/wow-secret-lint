import type { FunctionSummary, Taint } from './types.js';
export type TaintInput = Partial<Taint> & Pick<Taint, 'kind' | 'origin'>;
export declare const MAX_SUMMARY_PARAMS = 8;
export declare function taintRank(taint: TaintInput | null | undefined): 0 | 1 | 2;
/** Strip file-local binding ids and variable labels before exporting a taint value. */
export declare function detachTaint(taint: TaintInput | null | undefined): Taint | null;
/** Monotonic least upper bound on the bounded taint lattice. */
export declare function joinTaint(a: TaintInput | null | undefined, b: TaintInput | null | undefined): Taint | null;
export declare function taintEquals(a: Taint | null | undefined, b: Taint | null | undefined): boolean;
export interface SolveSummariesResult {
    iterations: number;
    converged: boolean;
}
export type SolvableSummary = Pick<FunctionSummary, 'name' | 'method' | 'secretReturns' | 'paramToReturn' | 'paramEffects' | 'fieldReturnEdges' | 'returnEdges' | 'callEdges'>;
/** Propagate cross-file taint and parameter-effect summaries to a bounded fixpoint. */
export declare function solveSummaries(fnSummaries: Map<string, SolvableSummary>, runtimeFields?: Map<string, Taint>, maxIterations?: number): SolveSummariesResult;
