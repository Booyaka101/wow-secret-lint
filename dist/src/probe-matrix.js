// Empirical probe-matrix ingestion for snapshots exported by WhyHidden (/whh probe export).
//
// Consumes schemaVersion 1 JSON and summarizes per-API empirical observations so live
// C_Secrets / issecretvalue() truth data can override or augment static API annotations
// without mutating the cached vendored snapshot.
import { readFile } from 'node:fs/promises';
export const PROBE_SCHEMA_VERSION = 1;
function isRecord(v) {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function errorMessage(err) {
    return err instanceof Error ? err.message : String(err);
}
/**
 * Validate and normalize a parsed probe-matrix payload.
 * Accepts either the full WhyHidden export envelope `{ schemaVersion: 1, snapshots: [...] }`
 * or a single snapshot object containing `apis`.
 */
export function parseProbeMatrix(raw, label = '<probe-matrix>') {
    if (!isRecord(raw)) {
        throw new Error(`probe matrix ${label} must be a JSON object`);
    }
    if (raw.snapshots !== undefined) {
        if (raw.schemaVersion !== undefined && raw.schemaVersion !== PROBE_SCHEMA_VERSION) {
            throw new Error(`probe matrix ${label} has unsupported schemaVersion ${String(raw.schemaVersion)} (expected ${PROBE_SCHEMA_VERSION})`);
        }
        if (!Array.isArray(raw.snapshots)) {
            throw new Error(`probe matrix ${label} has a non-array "snapshots" field`);
        }
        return {
            schemaVersion: PROBE_SCHEMA_VERSION,
            addon: typeof raw.addon === 'string' ? raw.addon : 'WhyHidden',
            snapshots: raw.snapshots.filter((s) => isRecord(s) && isRecord(s.apis)),
        };
    }
    if (isRecord(raw.apis)) {
        return {
            schemaVersion: PROBE_SCHEMA_VERSION,
            addon: typeof raw.addon === 'string' ? raw.addon : 'WhyHidden',
            snapshots: [raw],
        };
    }
    throw new Error(`probe matrix ${label} must contain a "snapshots" array or an "apis" map`);
}
/** Read and parse a probe-matrix JSON file from disk. */
export async function loadProbeMatrix(path) {
    let text;
    try {
        text = await readFile(path, 'utf8');
    }
    catch (err) {
        throw new Error(`cannot read probe matrix ${path}: ${errorMessage(err)}`);
    }
    let parsed;
    try {
        parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
    }
    catch (err) {
        throw new Error(`probe matrix ${path} is not valid JSON: ${errorMessage(err)}`);
    }
    return parseProbeMatrix(parsed, path);
}
function formatContextTag(context) {
    if (!context || typeof context !== 'object')
        return 'unknown';
    const parts = [];
    if (context.instanceType)
        parts.push(String(context.instanceType));
    if (context.unitToken)
        parts.push(String(context.unitToken));
    if (context.inCombat === true)
        parts.push('combat');
    return parts.length ? parts.join('/') : 'unknown';
}
/**
 * Aggregate empirical API verdicts across every snapshot in a probe matrix.
 * Indeterminate statuses never downgrade static secrecy annotations.
 */
export function summarizeProbeMatrix(matrix) {
    const normalized = parseProbeMatrix(matrix);
    const byApi = new Map();
    for (const snap of normalized.snapshots) {
        const ctx = snap.context && typeof snap.context === 'object' ? snap.context : {};
        const restricted = ctx.hasSecretRestrictions === true;
        const tag = formatContextTag(ctx);
        for (const [apiName, obs] of Object.entries(snap.apis || {})) {
            if (!obs || typeof obs !== 'object')
                continue;
            let rec = byApi.get(apiName);
            if (!rec) {
                rec = {
                    api: apiName,
                    secretCount: 0,
                    plainCount: 0,
                    restrictedPlainCount: 0,
                    emptyCount: 0,
                    unavailableCount: 0,
                    errorCount: 0,
                    secretContexts: new Set(),
                    secretReturnIndices: new Set(),
                    returnTypes: new Map(),
                };
                byApi.set(apiName, rec);
            }
            if (obs.status === 'secret' || obs.anySecret === true) {
                rec.secretCount += 1;
                rec.secretContexts.add(tag);
            }
            else if (obs.status === 'plain') {
                rec.plainCount += 1;
                if (restricted)
                    rec.restrictedPlainCount += 1;
            }
            else if (obs.status === 'empty') {
                rec.emptyCount += 1;
            }
            else if (obs.status === 'unavailable') {
                rec.unavailableCount += 1;
            }
            else if (obs.status === 'error') {
                rec.errorCount += 1;
            }
            if (Array.isArray(obs.returns)) {
                for (const ret of obs.returns) {
                    if (!ret || typeof ret !== 'object' || typeof ret.index !== 'number' || ret.index < 1)
                        continue;
                    const idx = ret.index - 1;
                    if (ret.secret === true)
                        rec.secretReturnIndices.add(idx);
                    if (typeof ret.type === 'string' && ret.type !== 'nil' && ret.type !== 'unknown' && !rec.returnTypes.has(idx)) {
                        rec.returnTypes.set(idx, ret.type);
                    }
                }
            }
        }
    }
    const observations = {};
    for (const [apiName, rec] of byApi) {
        let verdict = 'indeterminate';
        if (rec.secretCount > 0 && rec.plainCount === 0) {
            verdict = 'secret';
        }
        else if (rec.secretCount > 0 && rec.plainCount > 0) {
            verdict = 'conditional-secret';
        }
        else if (rec.restrictedPlainCount > 0) {
            verdict = 'plain-under-restrictions';
        }
        else if (rec.plainCount > 0) {
            verdict = 'plain-unrestricted';
        }
        observations[apiName] = {
            verdict,
            secretCount: rec.secretCount,
            plainCount: rec.plainCount,
            restrictedPlainCount: rec.restrictedPlainCount,
            emptyCount: rec.emptyCount,
            unavailableCount: rec.unavailableCount,
            errorCount: rec.errorCount,
            secretContexts: [...rec.secretContexts].sort(),
            secretReturnIndices: [...rec.secretReturnIndices].sort((a, b) => a - b),
            returnTypes: Object.fromEntries(rec.returnTypes),
        };
    }
    return {
        schemaVersion: normalized.schemaVersion,
        addon: normalized.addon,
        snapshotCount: normalized.snapshots.length,
        observations,
    };
}
function buildReturnsFromObservation(existingReturns, obs) {
    const base = Array.isArray(existingReturns) ? existingReturns.map((r) => ({ ...r })) : [];
    const maxIndex = Math.max(base.length - 1, ...obs.secretReturnIndices, ...Object.keys(obs.returnTypes).map(Number));
    if (maxIndex < 0)
        return base;
    for (let i = 0; i <= maxIndex; i++) {
        if (!base[i]) {
            base[i] = { name: `ret${i + 1}`, type: obs.returnTypes[i] ?? null, nilable: false };
        }
        if (obs.secretReturnIndices.includes(i)) {
            base[i].secretValue = true;
            delete base[i].neverSecret;
        }
    }
    return base;
}
/**
 * Return a cloned API index with empirical probe-matrix observations applied.
 * Never mutates the input `api` snapshot.
 */
export function applyProbeMatrix(api, matrix) {
    const summary = summarizeProbeMatrix(matrix);
    const functions = { ...api.functions };
    const confirmedSecret = [];
    const promotedSecret = [];
    const downgradedPlain = [];
    for (const [apiName, obs] of Object.entries(summary.observations)) {
        const keys = [apiName];
        const dot = apiName.indexOf('.');
        if (dot !== -1) {
            const ns = apiName.slice(0, dot);
            const bare = apiName.slice(dot + 1);
            if (functions[bare] && functions[bare].viaNamespace === ns)
                keys.push(bare);
        }
        if (obs.verdict === 'secret' || obs.verdict === 'conditional-secret') {
            const existed = Object.prototype.hasOwnProperty.call(functions, apiName);
            const wasSecret = existed && functions[apiName].secretReturns === true;
            if (wasSecret)
                confirmedSecret.push(apiName);
            else
                promotedSecret.push(apiName);
            for (const key of keys) {
                const prev = functions[key];
                const empirical = {
                    verdict: obs.verdict,
                    secretCount: obs.secretCount,
                    plainCount: obs.plainCount,
                    contexts: obs.secretContexts,
                };
                if (prev) {
                    functions[key] = {
                        ...prev,
                        secretReturns: true,
                        returns: buildReturnsFromObservation(prev.returns, obs),
                        empirical,
                    };
                }
                else {
                    const namespace = dot !== -1 ? apiName.slice(0, dot) : null;
                    functions[key] = {
                        secretReturns: true,
                        conditional: null,
                        secretArguments: null,
                        system: null,
                        namespace,
                        args: [],
                        returns: buildReturnsFromObservation([], obs),
                        empirical,
                    };
                }
            }
        }
        else if (obs.verdict === 'plain-under-restrictions') {
            const prev = functions[apiName];
            if (prev && prev.secretReturns === true) {
                downgradedPlain.push(apiName);
                for (const key of keys) {
                    const cur = functions[key];
                    if (!cur)
                        continue;
                    functions[key] = {
                        ...cur,
                        secretReturns: false,
                        returns: Array.isArray(cur.returns)
                            ? cur.returns.map((r) => {
                                const copy = { ...r };
                                delete copy.secretValue;
                                return copy;
                            })
                            : cur.returns,
                        empirical: {
                            verdict: obs.verdict,
                            secretCount: obs.secretCount,
                            plainCount: obs.plainCount,
                            restrictedPlainCount: obs.restrictedPlainCount,
                            contexts: [],
                        },
                    };
                }
            }
        }
    }
    return {
        api: { ...api, functions },
        summary: {
            schemaVersion: summary.schemaVersion,
            snapshotCount: summary.snapshotCount,
            observedApis: Object.keys(summary.observations).length,
            confirmedSecret: confirmedSecret.sort(),
            promotedSecret: promotedSecret.sort(),
            downgradedPlain: downgradedPlain.sort(),
        },
    };
}
