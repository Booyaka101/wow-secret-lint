export interface ParsedToc {
    path: string;
    metadata: Record<string, string>;
    files: string[];
    other: string[];
    interface: string[];
}
export interface ResolvedFile {
    relative: string;
    absolute: string;
}
export interface ResolvedTocFiles {
    resolved: ResolvedFile[];
    missing: string[];
    xml: string[];
}
/** Find .toc files in a directory. Returns absolute paths. */
export declare function findTocFiles(dir: string): Promise<string[]>;
/** True for a .toc whose filename suffix targets a non-retail flavour. */
export declare function isClassicToc(tocPath: string): boolean;
/** WoW Forever stamps its .toc files 1.60.x. Classic Era is 1.15.x, so 1.60 to 1.99 is Forever. */
export declare function isForeverInterface(id: number): boolean;
/**
 * The retail Interface number an id behaves as. Forever runs the Mainline client with the
 * 12.1.5 API, secret values included, so its ids read as 120105.
 */
export declare function mainlineInterface(id: number): number;
/**
 * True when every Interface id the target declares is a Forever one. Retail's removals do
 * not apply to such an addon, but they do to a .toc that also lists a retail id: that file
 * loads on both clients, and the symbol really is gone on one of them.
 */
export declare function isForeverOnly(ids: Array<string | number>): boolean;
/**
 * True when a parsed .toc can load on retail. A multi-flavour .toc counts as retail if any
 * of its Interface ids is a retail one, Forever's included. Packager tokens like
 * `@toc-version-retail@` are not numbers, so a .toc with no usable id is treated as retail
 * rather than silently skipped.
 */
export declare function isRetailToc(toc: Pick<ParsedToc, 'path' | 'interface'>): boolean;
/**
 * Find .toc files at `dir`, and if there are none, keep descending. Real repos often keep
 * the addon one or two levels down (WeakAuras/WeakAuras.toc), and walking every .lua instead
 * silently discards the flavour filtering that .toc discovery provides.
 */
export declare function findTocFilesDeep(dir: string, maxDepth?: number): Promise<string[]>;
/**
 * Parse a .toc file. `files` are addon-relative POSIX paths, in load order, for .lua entries only.
 */
export declare function parseToc(tocPath: string): Promise<ParsedToc>;
/**
 * Resolve a .toc's file list against the filesystem, following .xml script includes.
 * `xml` is every .xml actually visited, so callers can check the markup itself.
 */
export declare function resolveTocFiles(toc: ParsedToc): Promise<ResolvedTocFiles>;
/** Recursively collect .lua files under a directory (fallback when there is no .toc). */
export declare function collectLuaFiles(dir: string): Promise<string[]>;
export declare function toPosix(p: string): string;
