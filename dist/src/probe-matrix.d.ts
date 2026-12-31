import type { ApiSnapshot, ProbeMatrix, ProbeMatrixSummaryReport } from './types.js';
export declare const PROBE_SCHEMA_VERSION = 1;
export type ProbeVerdict = 'secret' | 'conditional-secret' | 'plain-under-restrictions' | 'plain-unrestricted' | 'indeterminate';
export interface ProbeObservationSummary {
    verdict: ProbeVerdict;
    secretCount: number;
    plainCount: number;
    restrictedPlainCount: number;
    emptyCount: number;
    unavailableCount: number;
    errorCount: number;
    secretContexts: string[];
    secretReturnIndices: number[];
    returnTypes: Record<number, string>;
}
export interface SummarizedProbeMatrix {
    schemaVersion: number;
    addon: string;
    snapshotCount: number;
    observations: Record<string, ProbeObservationSummary>;
}
export interface AppliedProbeMatrix {
    api: ApiSnapshot;
    summary: Omit<ProbeMatrixSummaryReport, 'path'>;
}
/**
 * Validate and normalize a parsed probe-matrix payload.
 * Accepts either the full WhyHidden export envelope `{ schemaVersion: 1, snapshots: [...] }`
 * or a single snapshot object containing `apis`.
 */
export declare function parseProbeMatrix(raw: unknown, label?: string): ProbeMatrix;
/** Read and parse a probe-matrix JSON file from disk. */
export declare function loadProbeMatrix(path: string): Promise<ProbeMatrix>;
/**
 * Aggregate empirical API verdicts across every snapshot in a probe matrix.
 * Indeterminate statuses never downgrade static secrecy annotations.
 */
export declare function summarizeProbeMatrix(matrix: unknown): SummarizedProbeMatrix;
/**
 * Return a cloned API index with empirical probe-matrix observations applied.
 * Never mutates the input `api` snapshot.
 */
export declare function applyProbeMatrix(api: ApiSnapshot, matrix: unknown): AppliedProbeMatrix;
