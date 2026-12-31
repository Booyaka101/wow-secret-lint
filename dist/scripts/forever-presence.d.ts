#!/usr/bin/env node
import type { ForeverClientInfo } from '../src/forever.js';
export declare const DEFAULT_OUT: string;
export declare const SOURCE = "Thunderz96/forever-addon-kit@data/forever_api.json";
export declare const SOURCE_LICENSE = "MIT";
export interface RawForeverScan {
    source?: string;
    source_note?: string;
    client?: ForeverClientInfo | null;
    functions: string[];
    namespaces: Record<string, string[]>;
}
export interface ForeverPresenceOutput {
    source: string;
    sourceLicense: string;
    client: ForeverClientInfo | null;
    generated: string;
    globalCount: number;
    namespaceCount: number;
    memberCount: number;
    globals: string[];
    namespaces: Record<string, string[]>;
}
/** Shape a raw client scan into the presence file, dropping everything the rules never ask about. */
export declare function buildPresence(scan: RawForeverScan, { generated }?: {
    generated?: string;
}): ForeverPresenceOutput;
