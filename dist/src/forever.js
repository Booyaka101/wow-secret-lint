// Which symbols exist on the WoW Forever client.
//
// Forever runs the modern client and has secret values, so every secret rule applies to it
// unchanged and keeps using the documented retail surface. What it did not inherit is retail's
// removals: checking a Forever-only addon against retail's removal list would flag symbols
// still present on Forever. Absence here is authoritative only for base-loaded symbols
// (REMOVED_CALLS), not lazy-loaded C_* namespaces.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PACKAGE_ROOT } from './root.js';
export const PRESENCE_PATH = join(PACKAGE_ROOT, 'data', 'forever-presence.json');
let symbols = null;
let client = null;
let source = null;
function load() {
    if (symbols)
        return;
    const presence = JSON.parse(readFileSync(PRESENCE_PATH, 'utf8'));
    client = presence.client;
    source = presence.source;
    symbols = new Set(presence.globals);
    for (const [namespace, members] of Object.entries(presence.namespaces)) {
        symbols.add(namespace);
        for (const member of members)
            symbols.add(`${namespace}.${member}`);
    }
}
/** The client the scan came from, for reporting which build a suppression rests on. */
export function foreverClient() {
    load();
    return client;
}
/** Where the presence scan came from. */
export function foreverSource() {
    load();
    return source;
}
/**
 * True when `name` exists on the Forever client. Takes the same dotted key space the rules
 * use, so both `GetWeaponEnchantInfo` and `C_DyeColor.GetDyeColorForItem` resolve.
 */
export function foreverHas(name) {
    load();
    return symbols.has(name);
}
