// Reads an addon .toc and returns the Lua files it loads, in load order.
//
// .toc files list one path per line, use Windows separators, and may carry `## Key: value`
// metadata plus `#` comments. Retail also supports `#@`-style packager directives, which we
// treat as comments.

import { readdir, readFile, stat } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep, posix } from 'node:path';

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

function errorCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code) : undefined;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Find .toc files in a directory. Returns absolute paths. */
export async function findTocFiles(dir: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    throw new Error(`cannot read directory ${dir}: ${errorCode(err) === 'ENOENT' ? 'no such directory' : errorMessage(err)}`);
  }
  return entries
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.toc'))
    .map((e) => join(dir, e.name))
    .sort();
}

/** True for a .toc whose filename suffix targets a non-retail flavour. */
export function isClassicToc(tocPath: string): boolean {
  const name = basename(tocPath, '.toc');
  return /_(Vanilla|TBC|Wrath|Cata|Mists|Classic)$/i.test(name);
}

// Retail interface ids have six digits (120001). Every Classic flavour uses five (11507,
// 40402, 50504), so the width tells them apart once Forever's ids are mapped.
const RETAIL_INTERFACE = 100000;

/** WoW Forever stamps its .toc files 1.60.x. Classic Era is 1.15.x, so 1.60 to 1.99 is Forever. */
export function isForeverInterface(id: number): boolean {
  return id >= 16000 && id < 20000;
}

/**
 * The retail Interface number an id behaves as. Forever runs the Mainline client with the
 * 12.1.5 API, secret values included, so its ids read as 120105.
 */
export function mainlineInterface(id: number): number {
  return isForeverInterface(id) ? 120105 : id;
}

/**
 * True when every Interface id the target declares is a Forever one. Retail's removals do
 * not apply to such an addon, but they do to a .toc that also lists a retail id: that file
 * loads on both clients, and the symbol really is gone on one of them.
 */
export function isForeverOnly(ids: Array<string | number>): boolean {
  const numbers = ids.map(Number).filter((n) => Number.isFinite(n));
  return numbers.length > 0 && numbers.every(isForeverInterface);
}

/**
 * True when a parsed .toc can load on retail. A multi-flavour .toc counts as retail if any
 * of its Interface ids is a retail one, Forever's included. Packager tokens like
 * `@toc-version-retail@` are not numbers, so a .toc with no usable id is treated as retail
 * rather than silently skipped.
 */
export function isRetailToc(toc: Pick<ParsedToc, 'path' | 'interface'>): boolean {
  if (isClassicToc(toc.path)) return false;
  const ids = toc.interface.map(Number).filter((n) => Number.isFinite(n));
  return ids.length ? ids.some((n) => mainlineInterface(n) >= RETAIL_INTERFACE) : true;
}

/**
 * Find .toc files at `dir`, and if there are none, keep descending. Real repos often keep
 * the addon one or two levels down (WeakAuras/WeakAuras.toc), and walking every .lua instead
 * silently discards the flavour filtering that .toc discovery provides.
 */
export async function findTocFilesDeep(dir: string, maxDepth = 3): Promise<string[]> {
  const here = await findTocFiles(dir);
  if (here.length || maxDepth <= 0) return here;
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!e.isDirectory()) continue;
    if (e.name === '.git' || e.name === 'node_modules' || e.name === '.github') continue;
    out.push(...(await findTocFilesDeep(join(dir, e.name), maxDepth - 1)));
  }
  return out;
}

function normalise(entry: string): string {
  return entry.split('\\').join('/');
}

/**
 * Parse a .toc file. `files` are addon-relative POSIX paths, in load order, for .lua entries only.
 */
export async function parseToc(tocPath: string): Promise<ParsedToc> {
  let text: string;
  try {
    text = await readFile(tocPath, 'utf8');
  } catch (err) {
    throw new Error(`cannot read ${tocPath}: ${errorCode(err) === 'ENOENT' ? 'no such file' : errorMessage(err)}`);
  }
  const metadata: Record<string, string> = {};
  const files: string[] = [];
  const other: string[] = [];
  for (const rawLine of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('##')) {
      const m = /^##\s*([^:]+):\s*(.*)$/.exec(line);
      if (m) metadata[m[1].trim()] = m[2].trim();
      continue;
    }
    if (line.startsWith('#')) continue;
    const entry = normalise(line.replace(/\s*\[[^\]]*\]\s*$/, '').trim());
    if (!entry) continue;
    if (entry.includes('[') || entry.includes(']')) continue;
    if (/\.lua$/i.test(entry)) files.push(entry);
    else other.push(entry);
  }
  const iface = (metadata.Interface || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return { path: tocPath, metadata, files, other, interface: iface };
}

const SCRIPT_TAG = /<\s*(Script|Include)\b[^>]*\bfile\s*=\s*(["'])([^"']+)\2/gi;

/**
 * Real addons commonly load their Lua from an .xml listed in the .toc (oUF, LittleWigs).
 * Follow <Script file="..."/> and <Include file="..."/> so those files are not skipped.
 */
async function expandXml(
  absXml: string,
  seen: Set<string>,
  out: string[],
  missing: string[],
  label: string
): Promise<void> {
  if (seen.has(absXml)) return;
  seen.add(absXml);
  let text: string;
  try {
    text = await readFile(absXml, 'utf8');
  } catch {
    missing.push(label);
    return;
  }
  const dir = dirname(absXml);
  SCRIPT_TAG.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SCRIPT_TAG.exec(text)) !== null) {
    const rel = normalise(m[3]);
    if (rel.includes('[') || rel.includes(']')) continue;
    const abs = resolve(dir, rel);
    if (/\.xml$/i.test(rel)) {
      await expandXml(abs, seen, out, missing, `${label} -> ${rel}`);
    } else if (/\.lua$/i.test(rel)) {
      try {
        const s = await stat(abs);
        if (!s.isFile()) throw new Error('not a file');
        out.push(abs);
      } catch {
        missing.push(`${label} -> ${rel}`);
      }
    }
  }
}

/**
 * Resolve a .toc's file list against the filesystem, following .xml script includes.
 * `xml` is every .xml actually visited, so callers can check the markup itself.
 */
export async function resolveTocFiles(toc: ParsedToc): Promise<ResolvedTocFiles> {
  const root = dirname(toc.path);
  const resolved: ResolvedFile[] = [];
  const missing: string[] = [];
  const seenXml = new Set<string>();
  const seenLua = new Set<string>();

  const push = (rel: string, abs: string): void => {
    if (seenLua.has(abs)) return;
    seenLua.add(abs);
    resolved.push({ relative: rel, absolute: abs });
  };

  for (const rel of toc.files) {
    const abs = resolve(root, rel);
    try {
      const s = await stat(abs);
      if (!s.isFile()) throw new Error('not a file');
      push(rel, abs);
    } catch {
      missing.push(rel);
    }
  }

  for (const rel of toc.other) {
    if (!/\.xml$/i.test(rel)) continue;
    const fromXml: string[] = [];
    await expandXml(resolve(root, rel), seenXml, fromXml, missing, rel);
    for (const abs of fromXml) push(relative(root, abs).split('\\').join('/'), abs);
  }

  return { resolved, missing, xml: [...seenXml] };
}

/** Recursively collect .lua files under a directory (fallback when there is no .toc). */
export async function collectLuaFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(current: string): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name === '.git' || e.name === 'node_modules' || e.name === 'Libs' || e.name === '.github') continue;
      const p = join(current, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile() && e.name.toLowerCase().endsWith('.lua')) out.push(p);
    }
  }
  await walk(dir);
  return out;
}

export function toPosix(p: string): string {
  return p.split(sep).join(posix.sep);
}
