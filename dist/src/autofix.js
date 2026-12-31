// Closed-loop verified autofix for high-confidence WoW secret-value findings.
//
// Invariant: NEVER emit an unverified edit. Every candidate patch is re-parsed with
// parseLua, re-analyzed with analyzeAst under the same cross-file context, and optionally
// checked by an external harness (such as wow-addon-sim).
import { execFile } from 'node:child_process';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import { analyzeAst, parseLua } from './analyze.js';
const execFileAsync = promisify(execFile);
/** High-confidence taint rules that can be resolved by issecretvalue() or C_CurveUtil. */
export const FIXABLE_RULES = new Set([
    'WSL001',
    'WSL002',
    'WSL003',
    'WSL004',
    'WSL005',
    'WSL006',
    'WSL007',
    'WSL010',
    'WSL012',
    'WSL013',
    'WSL022',
]);
const CURVE_TRIGGER_RULES = new Set(['WSL002', 'WSL007', 'WSL013']);
const COLOR_METHODS = new Set(['SetTextColor', 'SetVertexColor', 'SetStatusBarColor', 'SetColorTexture']);
const ALPHA_METHODS = new Set(['SetAlpha']);
const SIMPLE_PATH_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const QUOTED_PATH_RE = /'([A-Za-z_][A-Za-z0-9_.]*)'\s+derives from\b/;
const MAX_EXTRA_ITERATIONS = 4;
// ------------------------------------------------------------------ AST helpers
function detectNewline(source) {
    return source.includes('\r\n') ? '\r\n' : '\n';
}
function lineIndent(source, offset) {
    const prevNl = source.lastIndexOf('\n', Math.max(0, offset - 1));
    const lineStart = prevNl === -1 ? 0 : prevNl + 1;
    const prefix = source.slice(lineStart, offset);
    const match = prefix.match(/^[ \t]*/);
    return match ? match[0] : '';
}
function detectIndentUnit(source) {
    const match = source.match(/^(?:[ \t]+)/m);
    if (!match)
        return '  ';
    return match[0].startsWith('\t') ? '\t' : match[0].length >= 4 ? '    ' : '  ';
}
function indentBlock(text, extra, nl) {
    return text
        .split(/\r?\n/)
        .map((line) => (line.length ? extra + line : line))
        .join(nl);
}
function comparePos(lineA, colA, lineB, colB) {
    return lineA - lineB || colA - colB;
}
function locContains(loc, line, col0) {
    if (!loc)
        return false;
    return (comparePos(line, col0, loc.start.line, loc.start.column) >= 0 &&
        comparePos(line, col0, loc.end.line, loc.end.column) <= 0);
}
function stringLiteralValue(node) {
    if (!node || node.type !== 'StringLiteral')
        return null;
    if (node.value !== null && node.value !== undefined)
        return node.value;
    return node.raw.replace(/^\[=*\[([\s\S]*)\]=*\]$/, '$1').replace(/^["']|["']$/g, '');
}
/** Pure static Lua path safe to repeat inside `issecretvalue(path)` or `C_CurveUtil`. */
function staticPathOf(node) {
    if (!node)
        return null;
    if (node.type === 'Identifier')
        return node.name;
    if (node.type === 'MemberExpression' && node.indexer === '.') {
        const base = staticPathOf(node.base);
        return base ? `${base}.${node.identifier.name}` : null;
    }
    if (node.type === 'IndexExpression') {
        const base = staticPathOf(node.base);
        const key = stringLiteralValue(node.index);
        return base && key && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ? `${base}.${key}` : null;
    }
    return null;
}
function numericLiteralValue(node) {
    if (!node)
        return null;
    if (node.type === 'NumericLiteral')
        return node.value;
    if (node.type === 'UnaryExpression' && node.operator === '-' && node.argument.type === 'NumericLiteral') {
        return -node.argument.value;
    }
    return null;
}
/** Pure side-effect-free argument safe to move into CreateColor() or EvaluateColorValueFromBoolean(). */
function isPureValueExpr(node) {
    if (!node)
        return false;
    if (node.type === 'NumericLiteral' || node.type === 'Identifier')
        return true;
    if (node.type === 'UnaryExpression' && node.operator === '-')
        return isPureValueExpr(node.argument);
    if (node.type === 'MemberExpression' && node.indexer === '.')
        return isPureValueExpr(node.base);
    if (node.type === 'IndexExpression')
        return isPureValueExpr(node.base) && isPureValueExpr(node.index);
    if (node.type === 'BinaryExpression')
        return isPureValueExpr(node.left) && isPureValueExpr(node.right);
    return false;
}
/** Locate the innermost statement (and containing clause) covering `(line, col0)`. */
function findEnclosingStatement(ast, line, col0) {
    let best = null;
    function visitBlock(stmts, inFunction) {
        if (!Array.isArray(stmts))
            return;
        for (const stmt of stmts) {
            if (!stmt || !locContains(stmt.loc, line, col0))
                continue;
            best = { stmt, clause: null, inFunction };
            if (stmt.type === 'IfStatement') {
                for (const clause of stmt.clauses || []) {
                    if (clause.condition && locContains(clause.condition.loc, line, col0)) {
                        best = { stmt, clause, inCondition: true, inFunction };
                        return;
                    }
                    if (locContains(clause.loc, line, col0)) {
                        visitBlock(clause.body, inFunction);
                        return;
                    }
                }
            }
            else if (stmt.type === 'WhileStatement' ||
                stmt.type === 'RepeatStatement' ||
                stmt.type === 'DoStatement' ||
                stmt.type === 'ForNumericStatement' ||
                stmt.type === 'ForGenericStatement') {
                if ('condition' in stmt && stmt.condition && locContains(stmt.condition.loc, line, col0)) {
                    best = { stmt, clause: null, inCondition: true, inFunction };
                    return;
                }
                visitBlock(stmt.body, inFunction);
                return;
            }
            else if (stmt.type === 'FunctionDeclaration') {
                visitBlock(stmt.body, true);
                return;
            }
            else {
                visitNestedFunctions(stmt);
            }
            return;
        }
    }
    function visitNestedFunctions(node) {
        if (!node || typeof node !== 'object')
            return;
        if (Array.isArray(node)) {
            for (const item of node)
                visitNestedFunctions(item);
            return;
        }
        const rec = node;
        if (rec.type === 'FunctionDeclaration') {
            if (locContains(rec.loc, line, col0))
                visitBlock(rec.body, true);
            return;
        }
        for (const [key, val] of Object.entries(node)) {
            if (key === 'loc' || key === 'range')
                continue;
            if (val && typeof val === 'object')
                visitNestedFunctions(val);
        }
    }
    visitBlock(ast.body, false);
    return best;
}
/** Find the outermost AST node inside `root` whose start matches `(line, col0)`. */
function findNodeAt(root, line, col0) {
    let exact = null;
    let containing = null;
    function visit(node) {
        if (!node || typeof node !== 'object')
            return;
        if (Array.isArray(node)) {
            for (const item of node)
                visit(item);
            return;
        }
        const candidate = node;
        if (!candidate.type || !candidate.loc || !locContains(candidate.loc, line, col0))
            return;
        containing = candidate;
        if (!exact && candidate.loc.start.line === line && candidate.loc.start.column === col0) {
            exact = candidate;
        }
        for (const [key, val] of Object.entries(node)) {
            if (key === 'loc' || key === 'range')
                continue;
            if (val && typeof val === 'object')
                visit(val);
        }
    }
    visit(root);
    return exact ?? containing;
}
function pathForFinding(stmt, finding) {
    const col0 = Math.max(0, (finding.column ?? 1) - 1);
    const hit = findNodeAt(stmt, finding.line, col0);
    const msgMatch = typeof finding.message === 'string' ? finding.message.match(QUOTED_PATH_RE) : null;
    const msgPath = msgMatch && SIMPLE_PATH_RE.test(msgMatch[1]) ? msgMatch[1] : null;
    if (hit) {
        const direct = staticPathOf(hit);
        if (direct && SIMPLE_PATH_RE.test(direct))
            return direct;
        if (msgPath)
            return msgPath;
        if (hit.type === 'IndexExpression') {
            const basePath = staticPathOf(hit.base);
            if (basePath && SIMPLE_PATH_RE.test(basePath))
                return basePath;
        }
    }
    return msgPath;
}
function collectGuardPaths(stmt, findings) {
    const paths = [];
    const seen = new Set();
    for (const f of findings) {
        if (!FIXABLE_RULES.has(f.ruleId))
            continue;
        const col0 = Math.max(0, (f.column ?? 1) - 1);
        if (!locContains(stmt.loc, f.line, col0))
            continue;
        const p = pathForFinding(stmt, f);
        if (p && !seen.has(p)) {
            seen.add(p);
            paths.push(p);
        }
    }
    return paths;
}
function extractSingleSetterCall(body, source) {
    if (!Array.isArray(body) || body.length !== 1)
        return null;
    const stmt = body[0];
    if (!stmt || stmt.type !== 'CallStatement')
        return null;
    const call = stmt.expression;
    if (!call || call.type !== 'CallExpression')
        return null;
    if (!call.base || call.base.type !== 'MemberExpression' || call.base.indexer !== ':')
        return null;
    const method = call.base.identifier.name;
    const isColor = COLOR_METHODS.has(method);
    const isAlpha = ALPHA_METHODS.has(method);
    if (!isColor && !isAlpha)
        return null;
    const args = call.arguments || [];
    if (isColor && (args.length < 3 || args.length > 4))
        return null;
    if (isAlpha && args.length !== 1)
        return null;
    if (!args.every(isPureValueExpr))
        return null;
    if (!call.base.base.range || args.some((a) => !a.range))
        return null;
    const receiver = source.slice(call.base.base.range[0], call.base.base.range[1]);
    const argTexts = args.map((a) => source.slice(a.range[0], a.range[1]));
    return { receiver, method, kind: isColor ? 'color' : 'alpha', argTexts };
}
function formatCreateColor(argTexts) {
    const [r, g, b, a = '1'] = argTexts;
    return `CreateColor(${r}, ${g}, ${b}, ${a})`;
}
function extractBooleanCondition(cond) {
    if (!cond)
        return null;
    const direct = staticPathOf(cond);
    if (direct)
        return { expr: direct, negated: false };
    if (cond.type === 'UnaryExpression' && cond.operator === 'not') {
        const inner = staticPathOf(cond.argument);
        return inner ? { expr: inner, negated: true } : null;
    }
    if (cond.type === 'BinaryExpression' && (cond.operator === '==' || cond.operator === '~=')) {
        const leftPath = staticPathOf(cond.left);
        const rightPath = staticPathOf(cond.right);
        const lit = leftPath ? cond.right : rightPath ? cond.left : null;
        const expr = leftPath ?? rightPath;
        if (!expr || !lit || lit.type !== 'BooleanLiteral')
            return null;
        const isTrueBranch = cond.operator === '==' ? lit.value === true : lit.value === false;
        return { expr, negated: !isTrueBranch };
    }
    return null;
}
function extractThresholdCondition(cond) {
    if (!cond || cond.type !== 'BinaryExpression')
        return null;
    const op = cond.operator;
    const leftPath = staticPathOf(cond.left);
    const rightPath = staticPathOf(cond.right);
    const rightNum = numericLiteralValue(cond.right);
    const leftNum = numericLiteralValue(cond.left);
    // Normalize to `<expr> < <num>` or `<expr> >= <num>` so LuaCurveType.Step matches [t_k, t_{k+1}).
    if (leftPath && rightNum !== null) {
        if (op === '<')
            return { expr: leftPath, op: '<', value: rightNum };
        if (op === '>=')
            return { expr: leftPath, op: '>=', value: rightNum };
    }
    if (rightPath && leftNum !== null) {
        if (op === '>')
            return { expr: rightPath, op: '<', value: leftNum };
        if (op === '<=')
            return { expr: rightPath, op: '>=', value: leftNum };
    }
    return null;
}
/**
 * Attempt to rewrite a secret-branching color/alpha `if` statement into a zero-branch
 * `C_CurveUtil` call.
 */
function tryCurveUtilRewrite(stmt, source, stmtFindings, indent, indentUnit, nl) {
    if (!stmt || stmt.type !== 'IfStatement' || !stmt.range)
        return null;
    if (!stmtFindings.some((f) => CURVE_TRIGGER_RULES.has(f.ruleId)))
        return null;
    const clauses = stmt.clauses || [];
    const lastClause = clauses.at(-1);
    if (clauses.length < 2 || !lastClause || lastClause.type !== 'ElseClause')
        return null;
    const maybeCalls = clauses.map((c) => extractSingleSetterCall(c.body, source));
    if (maybeCalls.some((c) => c === null))
        return null;
    const calls = maybeCalls;
    const { receiver, method, kind } = calls[0];
    if (calls.some((c) => c.receiver !== receiver || c.method !== method))
        return null;
    const secretPaths = new Set(collectGuardPaths(stmt, stmtFindings));
    const [start, end] = stmt.range;
    if (clauses.length === 2 && clauses[0].type === 'IfClause') {
        const cond = extractBooleanCondition(clauses[0].condition);
        if (cond && secretPaths.has(cond.expr)) {
            const trueCall = cond.negated ? calls[1] : calls[0];
            const falseCall = cond.negated ? calls[0] : calls[1];
            if (kind === 'alpha') {
                return {
                    start,
                    end,
                    replacement: `${receiver}:${method}(C_CurveUtil.EvaluateColorValueFromBoolean(${cond.expr}, ${trueCall.argTexts[0]}, ${falseCall.argTexts[0]}))`,
                    strategy: 'curve-util-boolean-alpha',
                    summary: `rewrite secret boolean ${method} branch to C_CurveUtil.EvaluateColorValueFromBoolean(${cond.expr}, ...)`,
                };
            }
            const cTrue = formatCreateColor(trueCall.argTexts);
            const cFalse = formatCreateColor(falseCall.argTexts);
            const inner = indent + indentUnit;
            const replacement = [
                `do`,
                `${inner}local __wsl_color = C_CurveUtil.EvaluateColorFromBoolean(${cond.expr}, ${cTrue}, ${cFalse})`,
                `${inner}${receiver}:${method}(__wsl_color:GetRGBA())`,
                `${indent}end`,
            ].join(nl);
            return {
                start,
                end,
                replacement,
                strategy: 'curve-util-boolean-color',
                summary: `rewrite secret boolean ${method} branch to C_CurveUtil.EvaluateColorFromBoolean(${cond.expr}, ...)`,
            };
        }
    }
    if (kind === 'color') {
        const condClauses = clauses.slice(0, -1);
        const maybeParsed = condClauses.map((c) => extractThresholdCondition(c.condition));
        if (maybeParsed.every((p) => p !== null)) {
            const parsed = maybeParsed;
            const { expr, op } = parsed[0];
            if (secretPaths.has(expr) && parsed.every((p) => p.expr === expr && p.op === op)) {
                const values = parsed.map((p) => p.value);
                const points = [];
                if (op === '<' && values.every((v, idx) => idx === 0 || v > values[idx - 1])) {
                    const base = values[0] > 0 ? 0 : values[0] - 1;
                    points.push({ x: base, args: calls[0].argTexts });
                    for (let i = 0; i < values.length; i++) {
                        points.push({ x: values[i], args: calls[i + 1].argTexts });
                    }
                }
                else if (op === '>=' && values.every((v, idx) => idx === 0 || v < values[idx - 1])) {
                    const lowest = values[values.length - 1];
                    const base = lowest > 0 ? 0 : lowest - 1;
                    points.push({ x: base, args: calls[calls.length - 1].argTexts });
                    for (let i = values.length - 1; i >= 0; i--) {
                        points.push({ x: values[i], args: calls[i].argTexts });
                    }
                }
                if (points.length >= 2) {
                    const inner = indent + indentUnit;
                    const lines = [
                        `do`,
                        `${inner}local __wsl_curve = C_CurveUtil.CreateColorCurve()`,
                        `${inner}__wsl_curve:SetType(Enum.LuaCurveType.Step)`,
                        ...points.map((pt) => `${inner}__wsl_curve:AddPoint(${pt.x}, ${formatCreateColor(pt.args)})`),
                        `${inner}${receiver}:${method}(__wsl_curve:EvaluateUnpacked(${expr}))`,
                        `${indent}end`,
                    ];
                    return {
                        start,
                        end,
                        replacement: lines.join(nl),
                        strategy: 'curve-util-color-curve',
                        summary: `rewrite secret numeric ${method} ladder to C_CurveUtil.CreateColorCurve()`,
                    };
                }
            }
        }
    }
    return null;
}
// --------------------------------------------------- issecretvalue() guard synthesis
function synthesizeGuardEdit(stmtInfo, source, paths, indent, indentUnit, nl) {
    if (!paths.length)
        return null;
    const { stmt, clause, inCondition } = stmtInfo;
    const safeExpr = paths.map((p) => `not issecretvalue(${p})`).join(' and ');
    const secretExpr = paths.map((p) => `issecretvalue(${p})`).join(' or ');
    const label = paths.join(', ');
    if (stmt.type === 'IfStatement' &&
        inCondition &&
        clause &&
        clause.condition &&
        clause.condition.range &&
        (clause.type === 'ElseIfClause' || stmt.clauses.length === 1)) {
        const [cStart, cEnd] = clause.condition.range;
        const origCond = source.slice(cStart, cEnd);
        const wrapped = clause.condition.type === 'LogicalExpression' && clause.condition.operator === 'or'
            ? `(${origCond})`
            : origCond;
        return {
            start: cStart,
            end: cEnd,
            replacement: `${safeExpr} and ${wrapped}`,
            strategy: 'issecretvalue-guard',
            summary: `guard condition with ${safeExpr}`,
        };
    }
    if (!stmt.range)
        return null;
    const [start, end] = stmt.range;
    const origStmt = source.slice(start, end);
    if (stmt.type === 'LocalStatement') {
        if (!stmt.init || !stmt.init.length || !stmt.variables || !stmt.variables.length)
            return null;
        const firstVar = stmt.variables[0];
        const lastVar = stmt.variables[stmt.variables.length - 1];
        const firstInit = stmt.init[0];
        const lastInit = stmt.init[stmt.init.length - 1];
        if (!firstVar.range || !lastVar.range || !firstInit.range || !lastInit.range)
            return null;
        const varsText = source.slice(firstVar.range[0], lastVar.range[1]);
        const initText = source.slice(firstInit.range[0], lastInit.range[1]);
        const replacement = [
            `local ${varsText}`,
            `${indent}if ${safeExpr} then`,
            `${indent}${indentUnit}${varsText} = ${initText}`,
            `${indent}end`,
        ].join(nl);
        return {
            start,
            end,
            replacement,
            strategy: 'issecretvalue-guard',
            summary: `hoist local declaration and guard initializer for ${label}`,
        };
    }
    if (stmt.type === 'ReturnStatement') {
        const replacement = [`if ${secretExpr} then return nil end`, `${indent}${origStmt}`].join(nl);
        return {
            start,
            end,
            replacement,
            strategy: 'issecretvalue-guard',
            summary: `add early-exit issecretvalue guard before return for ${label}`,
        };
    }
    const body = indentBlock(origStmt, indentUnit, nl);
    const replacement = [`if ${safeExpr} then`, `${indent}${body}`, `${indent}end`].join(nl);
    return {
        start,
        end,
        replacement,
        strategy: 'issecretvalue-guard',
        summary: `wrap statement in issecretvalue guard for ${label}`,
    };
}
// -------------------------------------------------- closed-loop verification
function findingSignature(f) {
    return `${f.ruleId}\0${f.message}`;
}
function countBySignature(findings) {
    const map = new Map();
    for (const f of findings) {
        const sig = findingSignature(f);
        map.set(sig, (map.get(sig) ?? 0) + 1);
    }
    return map;
}
async function verifyCandidatePatch({ candidateSource, filePath, api, analyzeOptions, priorFindings, targetFinding, verifyHarness, }) {
    const { ast, parseError } = parseLua(candidateSource, filePath, { ranges: true });
    if (parseError || !ast) {
        return {
            ok: false,
            reason: 'syntax-error',
            detail: `patched Lua failed to parse at ${parseError?.line ?? 0}:${parseError?.column ?? 0}: ${parseError?.message ?? 'unknown'}`,
        };
    }
    const after = analyzeAst(ast, filePath, api, analyzeOptions);
    const beforeCounts = countBySignature(priorFindings);
    const afterCounts = countBySignature(after.findings);
    const newFindings = [];
    for (const [sig, afterCount] of afterCounts) {
        const beforeCount = beforeCounts.get(sig) ?? 0;
        if (afterCount > beforeCount) {
            const [ruleId, message] = sig.split('\0');
            newFindings.push({ ruleId: ruleId, message });
        }
    }
    if (newFindings.length) {
        const first = newFindings[0];
        return {
            ok: false,
            reason: 'introduced-new-findings',
            detail: `patch introduced ${first.ruleId}: ${first.message}`,
            newFindings,
        };
    }
    const targetSig = findingSignature(targetFinding);
    const beforeTarget = beforeCounts.get(targetSig) ?? 0;
    const afterTarget = afterCounts.get(targetSig) ?? 0;
    if (afterTarget >= beforeTarget || after.findings.length >= priorFindings.length) {
        return {
            ok: false,
            reason: 'finding-not-cleared',
            detail: `target ${targetFinding.ruleId} at ${targetFinding.line}:${targetFinding.column} did not clear after patching`,
        };
    }
    if (typeof verifyHarness === 'function') {
        let harnessResult;
        try {
            harnessResult = await verifyHarness({
                filePath,
                patchedSource: candidateSource,
                ast,
                beforeFindings: priorFindings,
                afterFindings: after.findings,
                targetFinding,
            });
        }
        catch (err) {
            return {
                ok: false,
                reason: 'harness-error',
                detail: err instanceof Error ? err.message : String(err),
            };
        }
        if (!harnessResult || harnessResult.ok !== true) {
            return {
                ok: false,
                reason: 'harness-failed',
                detail: (harnessResult && harnessResult.reason) || 'external harness rejected patch',
            };
        }
    }
    return {
        ok: true,
        ast,
        findings: after.findings,
        exports: after.exports,
        fieldExports: after.fieldExports,
    };
}
/** Create a closed-loop harness verifier backed by `wow-addon-sim`. */
export function createSimVerifier({ simPath, addonDir, extraArgs = [], timeoutMs = 15000, }) {
    const absSim = resolve(simPath);
    const absAddon = resolve(addonDir);
    return async function simVerify({ filePath, patchedSource, absolutePath }) {
        const stageRoot = await mkdtemp(join(tmpdir(), 'wsl-sim-verify-'));
        const stageAddon = join(stageRoot, 'addon');
        try {
            await cp(absAddon, stageAddon, { recursive: true });
            const targetAbs = absolutePath ? resolve(absolutePath) : resolve(absAddon, filePath);
            const rel = relative(absAddon, targetAbs);
            if (rel.startsWith('..')) {
                return { ok: false, reason: `patched file ${filePath} is outside addonDir ${absAddon}` };
            }
            const dest = join(stageAddon, rel);
            await writeFile(dest, patchedSource, 'utf8');
            await execFileAsync(process.execPath, [absSim, stageAddon, ...extraArgs], {
                cwd: dirname(absSim),
                timeout: timeoutMs,
            });
            return { ok: true };
        }
        catch (err) {
            const execErr = err;
            const output = [execErr.stdout, execErr.stderr, execErr.message].filter(Boolean).join('\n').trim();
            return { ok: false, reason: output || 'wow-addon-sim exited non-zero' };
        }
        finally {
            await rm(stageRoot, { recursive: true, force: true });
        }
    };
}
/** Build a compact unified diff between `before` and `after` (returns '' when equal). */
export function buildUnifiedDiff(filePath, before, after, context = 2) {
    if (before === after)
        return '';
    const a = before.split(/\r?\n/);
    const b = after.split(/\r?\n/);
    const n = a.length;
    const m = b.length;
    let prefix = 0;
    while (prefix < n && prefix < m && a[prefix] === b[prefix])
        prefix++;
    let suffix = 0;
    while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix])
        suffix++;
    const aMid = a.slice(prefix, n - suffix);
    const bMid = b.slice(prefix, m - suffix);
    const ops = [];
    for (let i = 0; i < prefix; i++)
        ops.push({ type: ' ', text: a[i], aLine: i + 1, bLine: i + 1 });
    if (aMid.length * bMid.length <= 200000) {
        const rows = aMid.length + 1;
        const cols = bMid.length + 1;
        const dp = new Int32Array(rows * cols);
        for (let i = aMid.length - 1; i >= 0; i--) {
            for (let j = bMid.length - 1; j >= 0; j--) {
                dp[i * cols + j] =
                    aMid[i] === bMid[j]
                        ? 1 + dp[(i + 1) * cols + (j + 1)]
                        : Math.max(dp[(i + 1) * cols + j], dp[i * cols + (j + 1)]);
            }
        }
        let i = 0;
        let j = 0;
        while (i < aMid.length && j < bMid.length) {
            if (aMid[i] === bMid[j]) {
                ops.push({ type: ' ', text: aMid[i], aLine: prefix + i + 1, bLine: prefix + j + 1 });
                i++;
                j++;
            }
            else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
                ops.push({ type: '-', text: aMid[i], aLine: prefix + i + 1, bLine: prefix + j + 1 });
                i++;
            }
            else {
                ops.push({ type: '+', text: bMid[j], aLine: prefix + i + 1, bLine: prefix + j + 1 });
                j++;
            }
        }
        while (i < aMid.length) {
            ops.push({ type: '-', text: aMid[i], aLine: prefix + i + 1, bLine: prefix + j + 1 });
            i++;
        }
        while (j < bMid.length) {
            ops.push({ type: '+', text: bMid[j], aLine: prefix + i + 1, bLine: prefix + j + 1 });
            j++;
        }
    }
    else {
        for (let i = 0; i < aMid.length; i++)
            ops.push({ type: '-', text: aMid[i], aLine: prefix + i + 1, bLine: prefix + 1 });
        for (let j = 0; j < bMid.length; j++)
            ops.push({ type: '+', text: bMid[j], aLine: prefix + aMid.length + 1, bLine: prefix + j + 1 });
    }
    for (let i = 0; i < suffix; i++) {
        ops.push({ type: ' ', text: a[n - suffix + i], aLine: n - suffix + i + 1, bLine: m - suffix + i + 1 });
    }
    const hunks = [];
    let idx = 0;
    while (idx < ops.length) {
        if (ops[idx].type === ' ') {
            idx++;
            continue;
        }
        const start = Math.max(0, idx - context);
        let end = idx;
        while (end < ops.length) {
            if (ops[end].type !== ' ') {
                end++;
                continue;
            }
            let nextChange = end;
            while (nextChange < ops.length && ops[nextChange].type === ' ' && nextChange - end < context * 2 + 1) {
                nextChange++;
            }
            if (nextChange < ops.length && ops[nextChange].type !== ' ') {
                end = nextChange;
            }
            else {
                end = Math.min(ops.length, end + context);
                break;
            }
        }
        hunks.push(ops.slice(start, end));
        idx = end;
    }
    const out = [`--- a/${filePath}`, `+++ b/${filePath}`];
    for (const hunk of hunks) {
        const aStart = hunk[0].aLine;
        const bStart = hunk[0].bLine;
        const aCount = hunk.filter((o) => o.type !== '+').length;
        const bCount = hunk.filter((o) => o.type !== '-').length;
        out.push(`@@ -${aStart},${aCount} +${bStart},${bCount} @@`);
        for (const op of hunk)
            out.push(`${op.type}${op.text}`);
    }
    return out.join('\n');
}
/**
 * Synthesize and verify autofixes for a single Lua source string.
 */
export async function autofixSource(source, filePath, api, options = {}) {
    const hasBom = source.startsWith('\uFEFF');
    const cleanOriginal = hasBom ? source.slice(1) : source;
    const nl = detectNewline(cleanOriginal);
    const indentUnit = detectIndentUnit(cleanOriginal);
    const verifyHarness = options.verifyHarness ?? null;
    const absolutePath = options.absolutePath ?? null;
    const customSynthesizer = options.synthesizer ?? null;
    const initialParse = parseLua(cleanOriginal, filePath, { ranges: true });
    if (initialParse.parseError || !initialParse.ast) {
        return {
            file: filePath,
            originalSource: source,
            patchedSource: source,
            changed: false,
            written: false,
            beforeCount: 0,
            afterCount: 0,
            applied: [],
            rejected: [],
            skipped: [],
            findings: [],
            parseError: initialParse.parseError,
            exports: [],
            fieldExports: [],
            diff: '',
        };
    }
    let currentSource = cleanOriginal;
    let currentAst = initialParse.ast;
    let currentAnalysis = analyzeAst(currentAst, filePath, api, options);
    const beforeCount = currentAnalysis.findings.length;
    const applied = [];
    const rejected = [];
    const skipped = [];
    const attempted = new Set();
    const maxIterations = Math.max(1, beforeCount + MAX_EXTRA_ITERATIONS);
    for (let iter = 0; iter < maxIterations; iter++) {
        const nextFinding = currentAnalysis.findings.find((f) => {
            const key = `${f.ruleId}:${f.line}:${f.column}:${f.message}`;
            return !attempted.has(key);
        });
        if (!nextFinding)
            break;
        const findingKey = `${nextFinding.ruleId}:${nextFinding.line}:${nextFinding.column}:${nextFinding.message}`;
        attempted.add(findingKey);
        if (!FIXABLE_RULES.has(nextFinding.ruleId)) {
            skipped.push({
                ruleId: nextFinding.ruleId,
                line: nextFinding.line,
                column: nextFinding.column,
                reason: 'rule-not-auto-fixable',
                message: nextFinding.message,
            });
            continue;
        }
        const col0 = Math.max(0, (nextFinding.column ?? 1) - 1);
        const stmtInfo = findEnclosingStatement(currentAst, nextFinding.line, col0);
        const stmt = stmtInfo?.stmt;
        if (!stmtInfo || !stmt || !stmt.range) {
            skipped.push({
                ruleId: nextFinding.ruleId,
                line: nextFinding.line,
                column: nextFinding.column,
                reason: 'no-enclosing-statement',
                message: nextFinding.message,
            });
            continue;
        }
        const stmtFindings = currentAnalysis.findings.filter((f) => locContains(stmt.loc, f.line, Math.max(0, (f.column ?? 1) - 1)));
        const indent = lineIndent(currentSource, stmt.range[0]);
        const guardPaths = collectGuardPaths(stmt, stmtFindings);
        const candidates = [];
        if (typeof customSynthesizer === 'function') {
            const injected = customSynthesizer({ stmtInfo, source: currentSource, finding: nextFinding, guardPaths });
            if (injected)
                candidates.push(injected);
        }
        else {
            const curveEdit = tryCurveUtilRewrite(stmt, currentSource, stmtFindings, indent, indentUnit, nl);
            if (curveEdit)
                candidates.push(curveEdit);
            const guardEdit = synthesizeGuardEdit(stmtInfo, currentSource, guardPaths, indent, indentUnit, nl);
            if (guardEdit)
                candidates.push(guardEdit);
        }
        if (!candidates.length) {
            skipped.push({
                ruleId: nextFinding.ruleId,
                line: nextFinding.line,
                column: nextFinding.column,
                reason: 'no-guardable-path',
                message: nextFinding.message,
            });
            continue;
        }
        let accepted = false;
        let lastRejection = null;
        for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
            const edit = candidates[cIdx];
            const candidateSource = currentSource.slice(0, edit.start) + edit.replacement + currentSource.slice(edit.end);
            const verdict = await verifyCandidatePatch({
                candidateSource,
                filePath,
                api,
                analyzeOptions: options,
                priorFindings: currentAnalysis.findings,
                targetFinding: nextFinding,
                verifyHarness: verifyHarness
                    ? (ctx) => verifyHarness({ ...ctx, absolutePath })
                    : null,
            });
            if (verdict.ok) {
                currentSource = candidateSource;
                currentAst = verdict.ast;
                currentAnalysis = {
                    findings: verdict.findings,
                    exports: verdict.exports,
                    fieldExports: verdict.fieldExports,
                    parseError: null,
                };
                applied.push({
                    ruleId: nextFinding.ruleId,
                    line: nextFinding.line,
                    column: nextFinding.column,
                    strategy: edit.strategy,
                    summary: edit.summary,
                    verified: true,
                });
                accepted = true;
                break;
            }
            if (!customSynthesizer &&
                edit.strategy === 'issecretvalue-guard' &&
                verdict.reason === 'introduced-new-findings' &&
                Array.isArray(verdict.newFindings) &&
                guardPaths.length < 4) {
                let added = false;
                for (const nf of verdict.newFindings) {
                    if (!FIXABLE_RULES.has(nf.ruleId))
                        continue;
                    const m = typeof nf.message === 'string' ? nf.message.match(QUOTED_PATH_RE) : null;
                    if (m && SIMPLE_PATH_RE.test(m[1]) && !guardPaths.includes(m[1])) {
                        guardPaths.push(m[1]);
                        added = true;
                    }
                }
                if (added) {
                    const refined = synthesizeGuardEdit(stmtInfo, currentSource, guardPaths, indent, indentUnit, nl);
                    if (refined) {
                        candidates.push(refined);
                        continue;
                    }
                }
            }
            lastRejection = {
                ruleId: nextFinding.ruleId,
                line: nextFinding.line,
                column: nextFinding.column,
                strategy: edit.strategy,
                reason: verdict.reason,
                detail: verdict.detail,
            };
        }
        if (!accepted && lastRejection) {
            rejected.push(lastRejection);
        }
    }
    const finalSource = hasBom ? '\uFEFF' + currentSource : currentSource;
    const changed = finalSource !== source;
    return {
        file: filePath,
        originalSource: source,
        patchedSource: finalSource,
        changed,
        written: false,
        beforeCount,
        afterCount: currentAnalysis.findings.length,
        applied,
        rejected,
        skipped,
        findings: currentAnalysis.findings,
        parseError: null,
        exports: currentAnalysis.exports,
        fieldExports: currentAnalysis.fieldExports,
        diff: changed ? buildUnifiedDiff(filePath, cleanOriginal, currentSource) : '',
    };
}
