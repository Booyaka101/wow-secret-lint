export interface ForeverClientInfo {
    version?: string;
    build?: string | number;
    interface?: number;
    [key: string]: unknown;
}
export declare const PRESENCE_PATH: string;
/** The client the scan came from, for reporting which build a suppression rests on. */
export declare function foreverClient(): ForeverClientInfo | null;
/** Where the presence scan came from. */
export declare function foreverSource(): string | null;
/**
 * True when `name` exists on the Forever client. Takes the same dotted key space the rules
 * use, so both `GetWeaponEnchantInfo` and `C_DyeColor.GetDyeColorForItem` resolve.
 */
export declare function foreverHas(name: string): boolean;
