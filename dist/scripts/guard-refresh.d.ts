#!/usr/bin/env node
export interface SnapshotLike {
    generated?: unknown;
    files?: unknown;
    ref?: unknown;
    commit?: unknown;
    source?: unknown;
    patch?: string | null;
    build?: number | null;
    [key: string]: unknown;
}
/** Drop the rebuild metadata fields that change independently of the API surface. */
export declare function stripVolatile(snapshot: SnapshotLike): Record<string, unknown>;
export declare function sameContent(a: SnapshotLike, b: SnapshotLike): boolean;
/** Order two dotted patch strings ("12.1.5"), -1/0/1. Missing/unparseable sorts lowest. */
export declare function comparePatch(a: string | null | undefined, b: string | null | undefined): number;
export interface GuardRefreshResult {
    patch: string | null;
    build: number | null;
    committedPatch: string | null;
    committedBuild: number | null;
    reverted: boolean;
    reason: 'older-patch' | 'older-build' | 'unchanged' | null;
}
/** Revert `path` unless the refresh is both newer and functionally different. */
export declare function guardRefresh(path: string, cwd?: string, against?: string | null): GuardRefreshResult;
