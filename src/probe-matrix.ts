// Empirical probe-matrix ingestion for snapshots exported by WhyHidden (/whh probe export).
//
// Consumes schemaVersion 1 JSON and summarizes per-API empirical observations so live
// C_Secrets / issecretvalue() truth data can override or augment static API annotations
// without mutating the cached vendored snapshot.

import { readFile } from 'node:fs/promises';
import type {
  ApiFunctionEntry,
  ApiReturnSpec,
  ApiSnapshot,
  EmpiricalMeta,
  ProbeContext,
  ProbeMatrix,
  ProbeMatrixSummaryReport,
  ProbeSnapshot,
} from './types.js';

export const PROBE_SCHEMA_VERSION = 1;

export type ProbeVerdict =
  | 'secret'
  | 'conditional-secret'
  | 'plain-under-restrictions'
  | 'plain-unrestricted'
  | 'indeterminate';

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

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Validate and normalize a parsed probe-matrix payload.
 * Accepts either the full WhyHidden export envelope `{ schemaVersion: 1, snapshots: [...] }`
 * or a single snapshot object containing `apis`.
 */
export function parseProbeMatrix(raw: unknown, label = '<probe-matrix>'): ProbeMatrix {
  if (!isRecord(raw)) {
    throw new Error(`probe matrix ${label} must be a JSON object`);
  }
  if (raw.snapshots !== undefined) {
    if (raw.schemaVersion !== undefined && raw.schemaVersion !== PROBE_SCHEMA_VERSION) {
      throw new Error(
        `probe matrix ${label} has unsupported schemaVersion ${String(raw.schemaVersion)} (expected ${PROBE_SCHEMA_VERSION})`
      );
    }
    if (!Array.isArray(raw.snapshots)) {
      throw new Error(`probe matrix ${label} has a non-array "snapshots" field`);
    }
    return {
      schemaVersion: PROBE_SCHEMA_VERSION,
      addon: typeof raw.addon === 'string' ? raw.addon : 'WhyHidden',
      snapshots: raw.snapshots.filter(
        (s): s is ProbeSnapshot => isRecord(s) && isRecord(s.apis)
      ),
    };
  }
  if (isRecord(raw.apis)) {
    return {
      schemaVersion: PROBE_SCHEMA_VERSION,
      addon: typeof raw.addon === 'string' ? raw.addon : 'WhyHidden',
      snapshots: [raw as unknown as ProbeSnapshot],
    };
  }
  throw new Error(`probe matrix ${label} must contain a "snapshots" array or an "apis" map`);
}

/** Read and parse a probe-matrix JSON file from disk. */
export async function loadProbeMatrix(path: string): Promise<ProbeMatrix> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    throw new Error(`cannot read probe matrix ${path}: ${errorMessage(err)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new Error(`probe matrix ${path} is not valid JSON: ${errorMessage(err)}`);
  }
  return parseProbeMatrix(parsed, path);
}

function formatContextTag(context: ProbeContext | undefined): string {
  if (!context || typeof context !== 'object') return 'unknown';
  const parts: string[] = [];
  if (context.instanceType) parts.push(String(context.instanceType));
  if (context.unitToken) parts.push(String(context.unitToken));
  if (context.inCombat === true) parts.push('combat');
  return parts.length ? parts.join('/') : 'unknown';
}

interface ApiAccumulator {
  api: string;
  secretCount: number;
  plainCount: number;
  restrictedPlainCount: number;
  emptyCount: number;
  unavailableCount: number;
  errorCount: number;
  secretContexts: Set<string>;
  secretReturnIndices: Set<number>;
  returnTypes: Map<number, string>;
}

/**
 * Aggregate empirical API verdicts across every snapshot in a probe matrix.
 * Indeterminate statuses never downgrade static secrecy annotations.
 */
export function summarizeProbeMatrix(matrix: unknown): SummarizedProbeMatrix {
  const normalized = parseProbeMatrix(matrix);
  const byApi = new Map<string, ApiAccumulator>();

  for (const snap of normalized.snapshots) {
    const ctx: ProbeContext = snap.context && typeof snap.context === 'object' ? snap.context : {};
    const restricted = ctx.hasSecretRestrictions === true;
    const tag = formatContextTag(ctx);

    for (const [apiName, obs] of Object.entries(snap.apis || {})) {
      if (!obs || typeof obs !== 'object') continue;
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
      } else if (obs.status === 'plain') {
        rec.plainCount += 1;
        if (restricted) rec.restrictedPlainCount += 1;
      } else if (obs.status === 'empty') {
        rec.emptyCount += 1;
      } else if (obs.status === 'unavailable') {
        rec.unavailableCount += 1;
      } else if (obs.status === 'error') {
        rec.errorCount += 1;
      }

      if (Array.isArray(obs.returns)) {
        for (const ret of obs.returns) {
          if (!ret || typeof ret !== 'object' || typeof ret.index !== 'number' || ret.index < 1) continue;
          const idx = ret.index - 1;
          if (ret.secret === true) rec.secretReturnIndices.add(idx);
          if (typeof ret.type === 'string' && ret.type !== 'nil' && ret.type !== 'unknown' && !rec.returnTypes.has(idx)) {
            rec.returnTypes.set(idx, ret.type);
          }
        }
      }
    }
  }

  const observations: Record<string, ProbeObservationSummary> = {};
  for (const [apiName, rec] of byApi) {
    let verdict: ProbeVerdict = 'indeterminate';
    if (rec.secretCount > 0 && rec.plainCount === 0) {
      verdict = 'secret';
    } else if (rec.secretCount > 0 && rec.plainCount > 0) {
      verdict = 'conditional-secret';
    } else if (rec.restrictedPlainCount > 0) {
      verdict = 'plain-under-restrictions';
    } else if (rec.plainCount > 0) {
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

function buildReturnsFromObservation(
  existingReturns: ApiReturnSpec[] | undefined,
  obs: ProbeObservationSummary
): ApiReturnSpec[] {
  const base: ApiReturnSpec[] = Array.isArray(existingReturns) ? existingReturns.map((r) => ({ ...r })) : [];
  const maxIndex = Math.max(
    base.length - 1,
    ...obs.secretReturnIndices,
    ...Object.keys(obs.returnTypes).map(Number)
  );
  if (maxIndex < 0) return base;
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
export function applyProbeMatrix(api: ApiSnapshot, matrix: unknown): AppliedProbeMatrix {
  const summary = summarizeProbeMatrix(matrix);
  const functions: Record<string, ApiFunctionEntry> = { ...api.functions };
  const confirmedSecret: string[] = [];
  const promotedSecret: string[] = [];
  const downgradedPlain: string[] = [];

  for (const [apiName, obs] of Object.entries(summary.observations)) {
    const keys = [apiName];
    const dot = apiName.indexOf('.');
    if (dot !== -1) {
      const ns = apiName.slice(0, dot);
      const bare = apiName.slice(dot + 1);
      if (functions[bare] && functions[bare].viaNamespace === ns) keys.push(bare);
    }

    if (obs.verdict === 'secret' || obs.verdict === 'conditional-secret') {
      const existed = Object.prototype.hasOwnProperty.call(functions, apiName);
      const wasSecret = existed && functions[apiName].secretReturns === true;
      if (wasSecret) confirmedSecret.push(apiName);
      else promotedSecret.push(apiName);

      for (const key of keys) {
        const prev = functions[key];
        const empirical: EmpiricalMeta = {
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
        } else {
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
    } else if (obs.verdict === 'plain-under-restrictions') {
      const prev = functions[apiName];
      if (prev && prev.secretReturns === true) {
        downgradedPlain.push(apiName);
        for (const key of keys) {
          const cur = functions[key];
          if (!cur) continue;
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
