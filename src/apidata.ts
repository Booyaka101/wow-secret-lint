// Builds and loads the vendored snapshot of Blizzard's generated API documentation.
//
// Parses Lua documentation tables via luaparse rather than regexing so nested tables and
// multi-line entries cannot skew the result.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import luaparse from './luaparse.js';
import { errorMessage } from './errors.js';
import type { LuaChunk, LuaExpression, LuaMemberExpression } from './lua-ast.js';
import { PACKAGE_ROOT } from './root.js';
import type {
  ApiArgSpec,
  ApiFunctionEntry,
  ApiReturnSpec,
  ApiSnapshot,
  ApiStructureEntry,
  AspectCheck,
  PreconditionEntry,
  StructureFieldMeta,
  WidgetMethodEntry,
} from './types.js';

export const SNAPSHOT_PATH = join(PACKAGE_ROOT, 'data', 'api-snapshot.json');

const REPO = 'Gethe/wow-ui-source';
const DOC_DIR = 'Interface/AddOns/Blizzard_APIDocumentationGenerated';

/** Branch the mirror publishes the current live build on. */
export const DEFAULT_REF = 'live';

const contentsUrl = (ref: string): string =>
  `https://api.github.com/repos/${REPO}/contents/${DOC_DIR}?ref=${encodeURIComponent(ref)}`;
const commitUrl = (ref: string): string =>
  `https://api.github.com/repos/${REPO}/commits/${encodeURIComponent(ref)}`;
const rawBase = (ref: string): string =>
  `https://raw.githubusercontent.com/${REPO}/${encodeURIComponent(ref)}/${DOC_DIR}/`;

interface LuaRef {
  __ref: string;
}

type LuaVal = string | number | boolean | null | LuaRef | LuaVal[] | { [key: string]: LuaVal };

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

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function hasRef(v: unknown): v is LuaRef {
  return isRecord(v) && typeof v.__ref === 'string';
}

/** A function-level key that makes the return value secret under some runtime condition. */
export function isConditionalKey(key: string): boolean {
  return /^Secret(When|In)[A-Z]/.test(key) || key === 'SecretReturnsForAspect';
}

/** Turn a luaparse literal/table node into a plain JS value. */
function toValue(node: LuaExpression | null | undefined): LuaVal {
  if (!node) return null;
  switch (node.type) {
    case 'StringLiteral':
      return node.value !== null && node.value !== undefined
        ? node.value
        : node.raw.replace(/^\[=*\[([\s\S]*)\]=*\]$/, '$1').replace(/^["']|["']$/g, '');
    case 'NumericLiteral':
    case 'BooleanLiteral':
      return node.value;
    case 'NilLiteral':
      return null;
    case 'UnaryExpression': {
      const inner = toValue(node.argument);
      return node.operator === '-' && typeof inner === 'number' ? -inner : inner;
    }
    case 'Identifier':
      return { __ref: node.name };
    case 'MemberExpression':
      return { __ref: flattenMember(node) };
    case 'TableConstructorExpression': {
      const arr: LuaVal[] = [];
      const obj: Record<string, LuaVal> = {};
      let hasKeys = false;
      for (const f of node.fields) {
        if (f.type === 'TableValue') {
          arr.push(toValue(f.value));
        } else if (f.type === 'TableKeyString') {
          hasKeys = true;
          obj[f.key.name] = toValue(f.value);
        } else if (f.type === 'TableKey') {
          hasKeys = true;
          const k = toValue(f.key);
          obj[String(hasRef(k) ? k.__ref : k)] = toValue(f.value);
        }
      }
      if (hasKeys && arr.length) return { ...obj, __array: arr };
      return hasKeys ? obj : arr;
    }
    default:
      return null;
  }
}

function flattenMember(node: LuaMemberExpression): string {
  const parts: string[] = [];
  let cur: LuaExpression = node;
  while (cur && cur.type === 'MemberExpression') {
    parts.unshift(cur.identifier.name);
    cur = cur.base;
  }
  if (cur && cur.type === 'Identifier') parts.unshift(cur.name);
  return parts.join('.');
}

function collectSystems(value: unknown, out: Record<string, unknown>[], seen = new Set<unknown>()): void {
  if (!value || typeof value !== 'object' || seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const v of value) collectSystems(v, out, seen);
    return;
  }
  const rec = value as Record<string, unknown>;
  if (rec.Type === 'System' || Array.isArray(rec.Functions) || Array.isArray(rec.Tables) || Array.isArray(rec.Predicates)) {
    out.push(rec);
    return;
  }
  for (const v of Object.values(rec)) collectSystems(v, out, seen);
}

function conditionsOf(entry: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(entry)) {
    if (!isConditionalKey(k)) continue;
    if (v === true) out.push(k);
    else if (Array.isArray(v)) {
      const aspects = v.map((a) => (hasRef(a) ? a.__ref.split('.').pop() ?? '' : String(a))).join('/');
      out.push(aspects ? `${k}(${aspects})` : k);
    }
  }
  return out;
}

/**
 * The forbidden aspects a method checks, as `{ aspect, argument, index? }`, or null.
 */
function aspectsOf(entry: Record<string, unknown>, args: ApiArgSpec[]): AspectCheck[] | null {
  const list = Array.isArray(entry.ChecksForbiddenAspects) ? entry.ChecksForbiddenAspects : [];
  const out: AspectCheck[] = [];
  for (const check of list) {
    if (!isRecord(check)) continue;
    const ref = hasRef(check.Aspect) ? check.Aspect.__ref : null;
    if (!ref) continue;
    const argument = typeof check.Argument === 'string' ? check.Argument : 'self';
    const rec: AspectCheck = { aspect: ref.split('.').pop() ?? ref, argument };
    if (argument !== 'self') rec.index = args.findIndex((a) => a.name === argument);
    out.push(rec);
  }
  return out.length ? out : null;
}

function mapReturns(list: unknown): ApiReturnSpec[] {
  return (Array.isArray(list) ? list : [])
    .filter(isRecord)
    .map((r) => {
      const out: ApiReturnSpec = {
        name: typeof r.Name === 'string' ? r.Name : null,
        type: typeof r.Type === 'string' ? r.Type : null,
        nilable: r.Nilable === true,
      };
      if (r.SecretValue === true) out.secretValue = true;
      if (r.ConditionalSecret === true) out.conditionalSecret = true;
      if (r.NeverSecret === true) out.neverSecret = true;
      return out;
    });
}

/** Extract every documented function and structure from one documentation file's Lua source. */
export function extractFile(luaSource: string, fileLabel = '<memory>'): ExtractedFile {
  let ast: LuaChunk;
  try {
    ast = luaparse.parse(luaSource, { locations: false, luaVersion: '5.1', comments: false });
  } catch (err) {
    throw new Error(`could not parse ${fileLabel}: ${errorMessage(err)}`);
  }

  const roots: LuaVal[] = [];
  for (const stmt of ast.body) {
    if (stmt.type === 'LocalStatement' || stmt.type === 'AssignmentStatement') {
      for (const init of stmt.init || []) {
        if (init.type === 'TableConstructorExpression') roots.push(toValue(init));
      }
    }
  }

  const systems: Record<string, unknown>[] = [];
  for (const r of roots) collectSystems(r, systems);

  const functions: ExtractedFunction[] = [];
  const structures: ExtractedStructure[] = [];
  const preconditions: ExtractedPrecondition[] = [];

  for (const sys of systems) {
    const namespace = typeof sys.Namespace === 'string' ? sys.Namespace : null;
    const system = typeof sys.Name === 'string' ? sys.Name : null;

    for (const f of Array.isArray(sys.Functions) ? sys.Functions : []) {
      if (!isRecord(f) || typeof f.Name !== 'string') continue;
      if (f.Type && f.Type !== 'Function') continue;
      const returns = mapReturns(f.Returns);
      const conditional = conditionsOf(f);
      const args: ApiArgSpec[] = (Array.isArray(f.Arguments) ? f.Arguments : [])
        .filter(isRecord)
        .map((a) => ({
          name: typeof a.Name === 'string' ? a.Name : null,
          type: typeof a.Type === 'string' ? a.Type : null,
          nilable: a.Nilable === true,
        }));
      for (const r of returns) if (r.conditionalSecret && !conditional.length) conditional.push('ConditionalSecret');
      functions.push({
        name: f.Name,
        namespace,
        system,
        aspects: aspectsOf(f, args),
        protectedFunction: f.IsProtectedFunction === true,
        secretReturns: f.SecretReturns === true || returns.some((r) => r.secretValue),
        conditional: conditional.length ? conditional : null,
        secretArguments: typeof f.SecretArguments === 'string' ? f.SecretArguments : null,
        flags: Object.keys(f).filter((k) => f[k] === true),
        args,
        returns,
      });
    }

    for (const t of Array.isArray(sys.Tables) ? sys.Tables : []) {
      if (!isRecord(t) || typeof t.Name !== 'string') continue;
      if (t.Type !== 'Structure') continue;
      const fields: Record<string, StructureFieldMeta> = {};
      let annotated = false;
      for (const fl of Array.isArray(t.Fields) ? t.Fields : []) {
        if (!isRecord(fl) || typeof fl.Name !== 'string') continue;
        const rec: StructureFieldMeta = { type: typeof fl.Type === 'string' ? fl.Type : null };
        if (fl.NeverSecret === true) {
          rec.neverSecret = true;
          annotated = true;
        }
        if (fl.ConditionalSecret === true) {
          rec.conditionalSecret = true;
          annotated = true;
        }
        if (fl.SecretValue === true) {
          rec.secretValue = true;
          annotated = true;
        }
        fields[fl.Name] = rec;
      }
      structures.push({ name: t.Name, annotated, fields });
    }

    for (const p of Array.isArray(sys.Predicates) ? sys.Predicates : []) {
      if (!isRecord(p) || typeof p.Name !== 'string' || p.Type !== 'Precondition') continue;
      preconditions.push({
        name: p.Name,
        failureMode: typeof p.FailureMode === 'string' ? p.FailureMode : null,
        documentation: Array.isArray(p.Documentation) ? p.Documentation.join(' ') : null,
      });
    }
  }

  return { functions, structures, preconditions };
}

/** Shape the per-file records into the on-disk snapshot. */
export function buildIndex(files: ExtractedFile[], meta: BuildIndexMeta = {}): ApiSnapshot {
  const functions: Record<string, ApiFunctionEntry> = {};
  const structures: Record<string, ApiStructureEntry> = {};
  const widgets: Record<string, Record<string, WidgetMethodEntry>> = {};
  const preconditions: Record<string, PreconditionEntry> = {};
  let secretReturnCount = 0;
  let conditionalCount = 0;

  for (const { preconditions: defs = [] } of files) {
    for (const { name, ...rest } of defs) preconditions[name] ??= rest;
  }

  for (const { structures: structs } of files) {
    for (const s of structs) {
      if (!structures[s.name] || (s.annotated && !structures[s.name].annotated)) {
        structures[s.name] = { annotated: s.annotated, fields: s.fields };
      }
    }
  }

  const put = (key: string, entry: ApiFunctionEntry, preferSecret: boolean): void => {
    const prev = functions[key];
    if (!prev || (preferSecret && !prev.secretReturns)) functions[key] = entry;
  };

  for (const { functions: fns } of files) {
    for (const fn of fns) {
      const entry: ApiFunctionEntry = {
        secretReturns: fn.secretReturns,
        conditional: fn.conditional,
        secretArguments: fn.secretArguments,
        system: fn.system,
        namespace: fn.namespace,
        args: fn.args,
        returns: fn.returns,
      };
      const guardedBy = (fn.flags ?? []).filter((k) => Object.hasOwn(preconditions, k));
      if (guardedBy.length) entry.preconditions = guardedBy;
      if (fn.secretReturns) secretReturnCount += 1;
      else if (fn.conditional) conditionalCount += 1;
      const restrictedSecretArgs =
        fn.secretArguments === 'NotAllowed' || fn.secretArguments === 'AllowedWhenUntainted';
      if (fn.system && (fn.aspects || fn.protectedFunction || restrictedSecretArgs)) {
        const bucket = (widgets[fn.system] ??= {});
        const rec: WidgetMethodEntry = {};
        if (fn.aspects) rec.aspects = fn.aspects;
        if (fn.protectedFunction) rec.protected = true;
        if (restrictedSecretArgs) rec.secretArguments = fn.secretArguments;
        bucket[fn.name] = rec;
      }
      const qualified = fn.namespace ? `${fn.namespace}.${fn.name}` : fn.name;
      put(qualified, entry, fn.secretReturns);
      if (fn.namespace) put(fn.name, { ...entry, viaNamespace: fn.namespace }, fn.secretReturns);
    }
  }

  const sorted = <T>(obj: Record<string, T>): Record<string, T> =>
    Object.fromEntries(Object.keys(obj).sort().map((k) => [k, obj[k]]));

  const ref = meta.ref ?? DEFAULT_REF;
  return {
    source: `${REPO}@${ref} ${DOC_DIR}`,
    ref,
    patch: meta.patch ?? null,
    build: meta.build ?? null,
    commit: meta.commit ?? null,
    generated: meta.generated ?? null,
    files: meta.files ?? null,
    functionCount: Object.keys(functions).length,
    structureCount: Object.keys(structures).length,
    secretReturnCount,
    conditionalCount,
    annotatedStructureCount: Object.values(structures).filter((s) => s.annotated).length,
    functions: sorted(functions),
    structures: sorted(structures),
    widgets: Object.fromEntries(Object.keys(widgets).sort().map((k) => [k, sorted(widgets[k])])),
    preconditions: sorted(preconditions),
  };
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'wow-secret-lint' },
  });
  if (res.status === 403 || res.status === 429) {
    throw new Error(
      `GitHub rate-limited the contents API (HTTP ${res.status}). Wait for the limit to reset or set GITHUB_TOKEN, then retry --refresh.`
    );
  }
  if (!res.ok) throw new Error(`GitHub contents API returned HTTP ${res.status} for ${url}`);
  return res.json();
}

/**
 * The patch and build the mirror tags a ref with. Gethe commits each client build as
 * "12.1.5 (69594)".
 */
export function parseBuildMessage(message: unknown): { patch: string | null; build: number | null } {
  const m = /^\s*(\d+(?:\.\d+)*)\s*\((\d+)\)/.exec(String(message ?? ''));
  return m ? { patch: m[1], build: Number(m[2]) } : { patch: null, build: null };
}

/** Rebuild the snapshot from the mirror. Only `--refresh` reaches the network. */
export async function refreshSnapshot({
  ref = DEFAULT_REF,
  onProgress,
  concurrency = 8,
  fetchImpl = fetch,
}: RefreshSnapshotOptions = {}): Promise<ApiSnapshot> {
  const listing = await getJson(contentsUrl(ref));
  if (!Array.isArray(listing)) throw new Error('GitHub contents API did not return a file listing');
  const names = listing
    .filter((f): f is { type: string; name: string } => isRecord(f) && f.type === 'file' && typeof f.name === 'string' && f.name.endsWith('.lua'))
    .map((f) => f.name)
    .sort();
  if (!names.length) throw new Error('no .lua documentation files found in the mirror');

  const parsed = new Array<ExtractedFile | undefined>(names.length);
  const failures: Array<{ file: string; error: string }> = [];
  let done = 0;
  let cursor = 0;

  async function worker(): Promise<void> {
    for (;;) {
      const i = cursor++;
      if (i >= names.length) return;
      const name = names[i];
      try {
        const res = await fetchImpl(rawBase(ref) + name, { headers: { 'user-agent': 'wow-secret-lint' } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        parsed[i] = extractFile(await res.text(), name);
      } catch (err) {
        failures.push({ file: name, error: errorMessage(err) });
      }
      done += 1;
      if (onProgress) onProgress({ done, total: names.length, file: name });
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, names.length) }, worker));

  if (failures.length > names.length / 10) {
    throw new Error(
      `${failures.length}/${names.length} documentation files failed to download or parse; refusing to write a ` +
        `partial snapshot. First failure: ${failures[0].file}: ${failures[0].error}`
    );
  }

  let head: { patch: string | null; build: number | null; sha: string | null } = { patch: null, build: null, sha: null };
  try {
    const commit = await getJson(commitUrl(ref));
    if (isRecord(commit)) {
      const commitObj = isRecord(commit.commit) ? commit.commit : null;
      head = {
        ...parseBuildMessage(commitObj ? commitObj.message : null),
        sha: typeof commit.sha === 'string' ? commit.sha : null,
      };
    }
  } catch {
    // An unreadable commit only costs the build stamp.
  }

  const index = buildIndex(parsed.filter((p): p is ExtractedFile => Boolean(p)), {
    generated: new Date().toISOString(),
    files: names.length,
    ref,
    patch: head.patch,
    build: head.build,
    commit: head.sha,
  });
  index.failures = failures;
  return index;
}

export async function writeSnapshot(index: ApiSnapshot, path = SNAPSHOT_PATH): Promise<string> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(index) + '\n', 'utf8');
  return path;
}

let cached: { path: string; index: ApiSnapshot } | null = null;

/** Load the vendored snapshot. Never touches the network. */
export async function loadSnapshot(path = SNAPSHOT_PATH): Promise<ApiSnapshot> {
  if (cached && cached.path === path) return cached.index;
  if (!existsSync(path)) {
    throw new Error(
      `API snapshot missing at ${path}. Run "wow-secret-lint --refresh" to rebuild it (needs network access).`
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(path, 'utf8'));
  } catch (err) {
    throw new Error(`API snapshot at ${path} is not readable JSON: ${errorMessage(err)}`);
  }
  const index = parsed as Partial<ApiSnapshot> | null;
  if (!index || typeof index.functions !== 'object' || index.functions === null) {
    throw new Error(`API snapshot at ${path} has no "functions" table; rebuild it with --refresh`);
  }
  index.structures ??= {};
  index.widgets ??= {};
  index.preconditions ??= {};
  const ready = index as ApiSnapshot;
  cached = { path, index: ready };
  return ready;
}
