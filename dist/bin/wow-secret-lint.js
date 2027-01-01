#!/usr/bin/env node
// wow-secret-lint CLI.
//
// Exit codes: 0 clean, 1 findings at error severity, 2 parse error or usage/runtime failure.
import process from 'node:process';
import { autofixPaths, lintPaths, VERSION } from '../src/index.js';
import { format, FORMATS, counts } from '../src/report.js';
import { refreshSnapshot, writeSnapshot, loadSnapshot, SNAPSHOT_PATH, DEFAULT_REF } from '../src/apidata.js';
import { applyBaselineFile, writeBaseline } from '../src/baseline.js';
import { errorMessage } from '../src/errors.js';
import { RULES, RULE_IDS, PATCHES, DEFAULT_PATCH, patchList, patchAtLeast } from '../src/rules.js';
const USAGE = `wow-secret-lint ${VERSION}
Static analysis for World of Warcraft retail addons: finds Secret Value violations
in Lua before they ship.

Usage:
  wow-secret-lint [options] <path>...

  <path>  an addon folder (its .toc files decide the file list), a .toc, or a .lua file.

Options:
  --format=<stylish|json|github>  output format (default: stylish)
  --game=<retail|classic>         classic has no secret values and exits 0 immediately
  --patch=<12.0|12.1|12.1.5|12.1.7|auto> which patch surface the built-in rules check
                                  (default: 12.1.7). An older value pins the rule set for
                                  addons still targeting an older client, byte for byte;
                                  auto reads the addon's own .toc Interface number
  --strict                        raise SecretReturns findings from warning to error.
                                  Off by default: see "the open question on severity"
                                  in the README before you gate CI on them.
  --conditional=<off|warn|error>  how to treat APIs Blizzard marks secret only under a
                                  runtime restriction, e.g. SecretWhenCooldownsRestricted
                                  or SecretInChatMessagingLockdown (default: off)
  --secret-guard=<names>          extra is-secret wrapper functions, comma separated.
                                  Names matching is*secret/has*secret are detected already.
  --access-guard=<names>          extra can-access wrapper functions, comma separated
  --disable=<ids>                 comma-separated rule ids to silence, e.g. WSL010,WSL011
  --max-warnings=<n>              exit 1 when warnings exceed n (default: unlimited)
  --baseline=<path>               suppress the findings recorded in this file and exit 1 on
                                  anything new since it was written (an explicit
                                  --max-warnings overrides the gating)
  --write-baseline=<path>         record every finding of this run to the file and exit 0,
                                  so an addon with a backlog can gate CI on new findings
  --snapshot=<path>               use a different API snapshot
  --probe-matrix=<path>           ingest a WhyHidden /whh probe JSON snapshot so live
                                  C_Secrets observations override/augment static API tables
  --fix                           synthesize and verify safe issecretvalue() guards and
                                  C_CurveUtil rewrites, writing only verified edits to disk
  --fix-dry-run                   synthesize and verify fixes without modifying files,
                                  printing unified diffs and verification results
  --verify-sim=<path>             optional path to wow-addon-sim.mjs used as an extra
                                  closed-loop runtime verification gate for --fix
  --refresh                       rebuild the vendored API snapshot from the public mirror
                                  (the only command that uses the network)
  --refresh-ref=<ref>             branch or tag of the mirror to rebuild from
                                  (default: ${DEFAULT_REF})
  --force                         let --refresh write a snapshot of an older client build
                                  than the one already vendored
  --rules                         print the rule table and exit
  --version                       print the version and exit
  -h, --help                      print this help and exit

Rules: ${RULE_IDS.join(' ')}
Docs:  https://github.com/Booyaka101/wow-secret-lint
`;
function fail(message, code = 2) {
    process.stderr.write(`wow-secret-lint: ${message}\n`);
    process.exit(code);
}
function matchesFlag(arg, flag) {
    return arg === flag || arg.startsWith(`${flag}=`);
}
function parseArgs(argv) {
    const opts = {
        format: 'stylish',
        game: 'retail',
        patch: DEFAULT_PATCH,
        conditional: 'off',
        strict: false,
        disable: [],
        secretGuards: [],
        accessGuards: [],
        maxWarnings: Infinity,
        baseline: undefined,
        writeBaseline: undefined,
        snapshot: undefined,
        probeMatrix: undefined,
        fix: false,
        fixDryRun: false,
        verifySim: undefined,
        refresh: false,
        refreshRef: DEFAULT_REF,
        force: false,
        rules: false,
        help: false,
        version: false,
        paths: [],
    };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--') {
            opts.paths.push(...argv.slice(i + 1));
            break;
        }
        const value = (a) => {
            const eq = a.indexOf('=');
            if (eq !== -1)
                return a.slice(eq + 1);
            i += 1;
            const next = argv[i];
            if (next === undefined)
                throw new Error(`option "${a}" needs a value`);
            return next;
        };
        if (arg === '-h' || arg === '--help')
            opts.help = true;
        else if (arg === '--version' || arg === '-v')
            opts.version = true;
        else if (arg === '--refresh')
            opts.refresh = true;
        else if (arg === '--force')
            opts.force = true;
        else if (arg === '--rules')
            opts.rules = true;
        else if (arg === '--strict')
            opts.strict = true;
        else if (arg === '--fix')
            opts.fix = true;
        else if (arg === '--fix-dry-run')
            opts.fixDryRun = true;
        else if (matchesFlag(arg, '--verify-sim'))
            opts.verifySim = value(arg);
        else if (matchesFlag(arg, '--format'))
            opts.format = value(arg);
        else if (matchesFlag(arg, '--game'))
            opts.game = value(arg);
        else if (matchesFlag(arg, '--patch'))
            opts.patch = value(arg);
        else if (matchesFlag(arg, '--conditional'))
            opts.conditional = value(arg);
        else if (matchesFlag(arg, '--secret-guard'))
            opts.secretGuards.push(...value(arg).split(',').map((s) => s.trim()).filter(Boolean));
        else if (matchesFlag(arg, '--access-guard'))
            opts.accessGuards.push(...value(arg).split(',').map((s) => s.trim()).filter(Boolean));
        else if (matchesFlag(arg, '--disable'))
            opts.disable = value(arg).split(',').map((s) => s.trim()).filter(Boolean);
        else if (matchesFlag(arg, '--max-warnings')) {
            const raw = value(arg).trim();
            opts.maxWarnings = raw === '' ? Number.NaN : Number(raw);
        }
        else if (matchesFlag(arg, '--write-baseline'))
            opts.writeBaseline = value(arg);
        else if (matchesFlag(arg, '--baseline'))
            opts.baseline = value(arg);
        else if (matchesFlag(arg, '--refresh-ref'))
            opts.refreshRef = value(arg);
        else if (matchesFlag(arg, '--probe-matrix'))
            opts.probeMatrix = value(arg);
        else if (matchesFlag(arg, '--snapshot'))
            opts.snapshot = value(arg);
        else if (arg.startsWith('-'))
            throw new Error(`unknown option "${arg}"`);
        else
            opts.paths.push(arg);
    }
    return opts;
}
async function main() {
    let opts;
    try {
        opts = parseArgs(process.argv.slice(2));
    }
    catch (err) {
        process.stderr.write(`wow-secret-lint: ${errorMessage(err)}\n\n${USAGE}`);
        process.exit(2);
    }
    if (opts.help) {
        process.stdout.write(USAGE);
        return 0;
    }
    if (opts.version) {
        const snap = await loadSnapshot(opts.snapshot).catch(() => null);
        const about = snap && snap.patch ? `snapshot ${snap.patch} (build ${snap.build ?? 'unknown'}), generated ${snap.generated ?? 'unknown'}` : 'snapshot unavailable';
        process.stdout.write(`${VERSION}\n${about}\n`);
        return 0;
    }
    if (opts.rules) {
        for (const id of RULE_IDS) {
            process.stdout.write(`${id}  ${RULES[id].severity.padEnd(7)}  ${RULES[id].summary}\n          ${RULES[id].source}\n`);
        }
        return 0;
    }
    if (opts.refresh) {
        process.stderr.write(`rebuilding API snapshot from Gethe/wow-ui-source@${opts.refreshRef} ...\n`);
        let index;
        try {
            let last = 0;
            index = await refreshSnapshot({
                ref: opts.refreshRef,
                onProgress: ({ done, total }) => {
                    if (done - last >= 50 || done === total) {
                        last = done;
                        process.stderr.write(`  ${done}/${total} documentation files\n`);
                    }
                },
            });
        }
        catch (err) {
            fail(`--refresh failed: ${errorMessage(err)}`);
        }
        const path = opts.snapshot ?? SNAPSHOT_PATH;
        const vendored = await loadSnapshot(path).catch(() => null);
        if (!opts.force && vendored && vendored.build && index.build && index.build < vendored.build) {
            process.stderr.write(`wow-secret-lint: @${opts.refreshRef} is still ${index.patch ?? '?'} (build ${index.build}), older than ` +
                `the vendored ${vendored.patch ?? '?'} (build ${vendored.build}); left the snapshot alone. ` +
                `Pass --force to write it anyway.\n`);
            return 0;
        }
        await writeSnapshot(index, path);
        process.stderr.write(`wrote ${path}: patch ${index.patch ?? 'unknown'} build ${index.build ?? 'unknown'}, ` +
            `${index.functionCount} functions, ${index.secretReturnCount} with SecretReturns=true, ` +
            `${index.conditionalCount} conditionally secret, ${index.structureCount} structures\n`);
        if (index.failures && index.failures.length) {
            process.stderr.write(`  ${index.failures.length} file(s) could not be read: ${index.failures.map((f) => f.file).join(', ')}\n`);
        }
        return 0;
    }
    if (!FORMATS.includes(opts.format)) {
        fail(`unknown format "${opts.format}" (expected one of: ${FORMATS.join(', ')})`);
    }
    if (!['retail', 'classic'].includes(opts.game))
        fail(`unknown game "${opts.game}" (expected retail or classic)`);
    if (opts.patch !== 'auto' && !PATCHES.includes(opts.patch)) {
        fail(`unknown --patch "${opts.patch}" (expected ${patchList()}, or auto)`);
    }
    if (!['warn', 'error', 'off'].includes(opts.conditional)) {
        fail(`unknown --conditional "${opts.conditional}" (expected warn, error or off)`);
    }
    for (const id of opts.disable) {
        if (!RULE_IDS.includes(id))
            fail(`unknown rule id "${id}" in --disable (known: ${RULE_IDS.join(', ')})`);
    }
    if (Number.isNaN(opts.maxWarnings))
        fail('--max-warnings needs a number');
    if (opts.baseline && opts.writeBaseline)
        fail('use either --baseline or --write-baseline, not both');
    if (opts.fix && opts.fixDryRun)
        fail('use either --fix or --fix-dry-run, not both');
    if (!opts.paths.length) {
        process.stderr.write(`wow-secret-lint: no path given\n\n${USAGE}`);
        process.exit(2);
    }
    if (opts.game === 'classic') {
        if (opts.format === 'stylish')
            process.stdout.write('classic has no secret values; nothing to check\n');
        else if (opts.format === 'github')
            process.stdout.write('::notice::classic has no secret values; nothing to check\n');
        else
            process.stdout.write(`${JSON.stringify({ version: VERSION, game: 'classic', findings: [], parseErrors: [], summary: { errors: 0, warnings: 0, parseErrors: 0 } }, null, 2)}\n`);
        return 0;
    }
    const snapshot = await loadSnapshot(opts.snapshot).catch(() => null);
    if (snapshot && snapshot.patch && opts.patch !== 'auto' && !patchAtLeast(snapshot.patch, opts.patch)) {
        process.stderr.write(`wow-secret-lint: the vendored snapshot is patch ${snapshot.patch} but --patch is ${opts.patch}; ` +
            `the rules that read the snapshot are checking an older API surface. Run --refresh.\n`);
    }
    let merged;
    const runOpts = {
        game: opts.game,
        patch: opts.patch,
        conditional: opts.conditional,
        strict: opts.strict,
        disable: opts.disable,
        secretGuards: opts.secretGuards,
        accessGuards: opts.accessGuards,
        snapshotPath: opts.snapshot,
        probeMatrixPath: opts.probeMatrix,
    };
    try {
        if (opts.fix || opts.fixDryRun) {
            merged = await autofixPaths(opts.paths, {
                ...runOpts,
                dryRun: opts.fixDryRun,
                simPath: opts.verifySim,
            });
        }
        else {
            merged = await lintPaths(opts.paths, runOpts);
        }
    }
    catch (err) {
        fail(errorMessage(err));
    }
    if (opts.writeBaseline) {
        const baseline = await writeBaseline(opts.writeBaseline, merged).catch((err) => fail(`cannot write baseline: ${errorMessage(err)}`));
        process.stdout.write(format(merged, opts.format) + '\n');
        process.stderr.write(`wrote ${opts.writeBaseline}: ${baseline.entries.length} entries covering ${merged.findings.length} findings\n`);
        return 0;
    }
    if (opts.baseline) {
        await applyBaselineFile(merged, opts.baseline).catch((err) => fail(errorMessage(err)));
        if (opts.maxWarnings === Infinity)
            opts.maxWarnings = 0;
    }
    process.stdout.write(format(merged, opts.format) + '\n');
    const { errors, warnings } = counts(merged);
    if (merged.parseErrors.length)
        return 2;
    if (errors > 0)
        return 1;
    if (warnings > opts.maxWarnings)
        return 1;
    return 0;
}
main()
    .then((code) => process.exit(code))
    .catch((err) => {
    const detail = err instanceof Error && err.stack ? err.stack : String(err);
    process.stderr.write(`wow-secret-lint: unexpected failure: ${detail}\n`);
    process.exit(2);
});
