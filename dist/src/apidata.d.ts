import type { ApiArgSpec, ApiReturnSpec, ApiSnapshot, AspectCheck, PreconditionEntry, StructureFieldMeta } from './types.js';
export declare const SNAPSHOT_PATH: string;
/** Branch the mirror publishes the current live build on. */
export declare const DEFAULT_REF = "live";
interface ExtractedFunction {
    name: string;
    namespace: string | null;
    system: string | null;
    aspects?: AspectCheck[] | null;
    protectedFunction?: boolean;
    secretReturns: boolean;
    conditional: string[] | null;
    secretArguments: string | null;
    flags?: string[];
    args: ApiArgSpec[];
    returns: ApiReturnSpec[];
}
interface ExtractedStructure {
    name: string;
    annotated: boolean;
    fields: Record<string, StructureFieldMeta>;
}
interface ExtractedPrecondition extends PreconditionEntry {
    name: string;
}
export interface ExtractedFile {
    functions: ExtractedFunction[];
    structures: ExtractedStructure[];
    preconditions?: ExtractedPrecondition[];
}
export interface BuildIndexMeta {
    ref?: string;
    patch?: string | null;
    build?: number | null;
    commit?: string | null;
    generated?: string | null;
    files?: number | null;
}
export interface RefreshProgress {
    done: number;
    total: number;
    file: string;
}
export interface RefreshSnapshotOptions {
    ref?: string;
    onProgress?: (progress: RefreshProgress) => void;
    concurrency?: number;
    fetchImpl?: typeof fetch;
}
/** A function-level key that makes the return value secret under some runtime condition. */
export declare function isConditionalKey(key: string): boolean;
/** Extract every documented function and structure from one documentation file's Lua source. */
export declare function extractFile(luaSource: string, fileLabel?: string): ExtractedFile;
/** Shape the per-file records into the on-disk snapshot. */
export declare function buildIndex(files: ExtractedFile[], meta?: BuildIndexMeta): ApiSnapshot;
/**
 * The patch and build the mirror tags a ref with. Gethe commits each client build as
 * "12.1.5 (69594)".
 */
export declare function parseBuildMessage(message: unknown): {
    patch: string | null;
    build: number | null;
};
/** Rebuild the snapshot from the mirror. Only `--refresh` reaches the network. */
export declare function refreshSnapshot({ ref, onProgress, concurrency, fetchImpl, }?: RefreshSnapshotOptions): Promise<ApiSnapshot>;
export declare function writeSnapshot(index: ApiSnapshot, path?: string): Promise<string>;
/** Load the vendored snapshot. Never touches the network. */
export declare function loadSnapshot(path?: string): Promise<ApiSnapshot>;
export {};
