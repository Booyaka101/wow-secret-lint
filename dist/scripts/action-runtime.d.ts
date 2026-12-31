export interface RuntimeInfo {
    removedOn: string | null;
}
export declare const RUNTIMES: Record<string, RuntimeInfo>;
export declare const LEAD_DAYS = 180;
/** The declared runtime, unquoted. */
export declare function readUsing(file: string): string | null;
/** Rewrite only `runs.using` for probing a validator whose schema predates a newer runtime. */
export declare function withRuntime(text: string, runtime: string): string;
export interface RuntimeCheckResult {
    ok: boolean;
    reason: string;
}
/** `ok: false` means change it now. */
export declare function checkRuntime(using: string | null | undefined, now?: Date): RuntimeCheckResult;
