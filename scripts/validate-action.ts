#!/usr/bin/env node
/**
 * `action-validator action.yml`, minus the stale `runs.using` enum in @action-validator/core 0.6.0.
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { basename, join, resolve } from 'node:path';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import process from 'node:process';

import { readUsing, withRuntime, checkRuntime } from './action-runtime.js';

const SCHEMA_RUNTIMES = new Set(['node12', 'node16', 'node20', 'composite', 'docker']);
const SCHEMA_KNOWN_RUNTIME = 'node20';

const CLI = createRequire(import.meta.url).resolve('@action-validator/cli/cli.mjs');
const target = resolve(process.argv[2] ?? 'action.yml');

if (!existsSync(target)) {
  console.error(`validate-action: no such file: ${target}`);
  process.exit(1);
}

function validate(file: string): { ok: boolean; output: string } {
  const r = spawnSync(process.execPath, [CLI, file], { encoding: 'utf8' });
  return { ok: r.status === 0, output: (r.stdout ?? '') + (r.stderr ?? '') };
}

function reportFailure(output: string): never {
  console.error(`validate-action: ${basename(target)} failed validation.\n`);
  console.error(output.trim());
  process.exit(1);
}

const using = readUsing(target);
const runtime = checkRuntime(using);
if (!runtime.ok) {
  console.error(`validate-action: ${runtime.reason}`);
  process.exit(1);
}

const direct = validate(target);
if (direct.ok) {
  console.log(`validate-action: ${basename(target)} is valid (runs.using: ${using}, ${runtime.reason}).`);
  process.exit(0);
}

if (using && SCHEMA_RUNTIMES.has(using)) reportFailure(direct.output);

const tmp = mkdtempSync(join(tmpdir(), 'validate-action-'));
const probe = join(tmp, 'action.yml');
writeFileSync(probe, withRuntime(readFileSync(target, 'utf8'), SCHEMA_KNOWN_RUNTIME));
const swapped = validate(probe);
rmSync(tmp, { recursive: true, force: true });

if (swapped.ok) {
  console.log(
    `validate-action: ${basename(target)} is valid.\n` +
      `  The bundled @action-validator schema (0.6.0, 2024-02-23) rejects runs.using: ${using};\n` +
      `  it validates clean as ${SCHEMA_KNOWN_RUNTIME}, so the runtime enum was the only objection.`
  );
  process.exit(0);
}

reportFailure(swapped.output);
