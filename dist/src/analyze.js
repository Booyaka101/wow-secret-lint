// Scope chains, taint propagation, and cross-file summary extraction/application.
import luaparse from './luaparse.js';
import { MAX_SUMMARY_PARAMS, detachTaint, joinTaint } from './summaries.js';
import { RULES, guardByName, SCRUBBERS, ALLOWED_SINKS, CURVE_FACTORIES, CURVE_METHOD_SECRET_ARGUMENTS, COMBAT_LOG_EVENTS, COMBAT_LOG_REPLACEMENT, booleanTestSeverity, DEFAULT_PATCH, AURA_SECRET_APIS, AURA_ERRORING_CALLS, IDENTITY_SECRET_APIS, SELF_EXEMPT_TOKENS, AURA_STATE_IDENTITY_APIS, CATEGORY_RULES, ITERATORS, AURA_SUGGESTION, REMOVED_CALLS, REMOVED_SCRIPTS, REMOVED_TEMPLATE, REMOVED_TEMPLATE_MESSAGE, RENAMED_STRUCT_FIELDS, ASPECT_FRAME_TYPES, AURA_GROUP_METHODS, FORBIDDEN_ASPECT_METHODS, patchAtLeast, NEW_ASPECT_RULES, ANIMATION_SYSTEMS, PANDEMIC_KINDS, PANDEMIC_ANIMATION_METHODS, ANIMATION_FACTORIES, COOLDOWN_SYSTEM, COOLDOWN_FIELDS, COOLDOWN_SUGGESTION, HOOK_SUGGESTION, PROTECTED_COOLDOWN_GLOBAL, PROTECTED_BUTTON_GLOBAL, isProtectedTemplate, TRANSLITERATOR_PRECONDITION, refusedTransliterator, C_INTL_1217_SECRET_ALLOWED, C_INTL_1217_ALLOWED_LIST, isPlayerOnlyUnitToken, GUID_SPLIT_CALLS, GUID_MATCH_CALLS, GUID_OBFUSCATED_FIELDS, guidMatchCapturesRealm, } from './rules.js';
import { foreverHas } from './forever.js';
const ARITHMETIC = new Set(['+', '-', '*', '/', '%', '^']);
/** Stands in for whatever name each file gives the addon's private table. */
const NS_ROOT = '<ns>';
const RELATIONAL = new Set(['<', '<=', '>', '>=', '==', '~=']);
const SINK_OP_LABELS = {
    WSL001: 'arithmetic',
    WSL002: 'comparison',
    WSL003: 'function call',
    WSL004: 'length operator (#)',
    WSL005: 'table indexing',
    WSL006: 'restricted API argument',
    WSL007: 'boolean test',
    WSL012: 'aura secret operation',
    WSL013: 'identity secret operation',
    WSL022: 'refused transliterator',
};
function mapArgToParam(argIndex, callIsMethod, defIsMethod) {
    if (callIsMethod === defIsMethod)
        return argIndex;
    return callIsMethod ? argIndex + 1 : argIndex - 1;
}
function mapParamToArg(paramIndex, callIsMethod, defIsMethod) {
    if (callIsMethod === defIsMethod)
        return paramIndex;
    return callIsMethod ? paramIndex - 1 : paramIndex + 1;
}
/** Depth-first walk of an AST subtree. Return false from `visit` to prune that branch. */
function walk(node, visit) {
    if (!node || typeof node !== 'object')
        return;
    if (Array.isArray(node)) {
        for (const child of node)
            walk(child, visit);
        return;
    }
    const candidate = node;
    if (candidate.type && visit(candidate) === false)
        return;
    for (const [key, value] of Object.entries(node)) {
        if (key === 'loc' || key === 'range')
            continue;
        if (value && typeof value === 'object')
            walk(value, visit);
    }
}
class Scope {
    parent;
    vars;
    guids;
    constructor(parent = null) {
        this.parent = parent;
        this.vars = new Map();
        this.guids = new Map();
    }
    declare(name, taint) {
        this.vars.set(name, taint ?? null);
    }
    lookupScope(name) {
        for (let s = this; s; s = s.parent)
            if (s.vars.has(name))
                return s;
        return null;
    }
    get(name) {
        const s = this.lookupScope(name);
        return s ? s.vars.get(name) : undefined;
    }
    set(name, taint) {
        const s = this.lookupScope(name);
        (s ?? this).vars.set(name, taint ?? null);
    }
    guid(name) {
        const s = this.lookupScope(name);
        return s ? s.guids.get(name) : undefined;
    }
    setGuid(name, origin) {
        const s = this.lookupScope(name) ?? this;
        if (origin)
            s.guids.set(name, origin);
        else
            s.guids.delete(name);
    }
    clone() {
        const copy = new Scope(this.parent ? this.parent.clone() : null);
        for (const [k, v] of this.vars)
            copy.vars.set(k, v);
        for (const [k, v] of this.guids)
            copy.guids.set(k, v);
        return copy;
    }
}
function stringValue(node) {
    if (!node || node.type !== 'StringLiteral')
        return null;
    if (node.value !== null && node.value !== undefined)
        return node.value;
    return node.raw.replace(/^\[=*\[([\s\S]*)\]=*\]$/, '$1').replace(/^["']|["']$/g, '');
}
function pos(node) {
    const loc = node && node.loc ? node.loc.start : null;
    return { line: loc ? loc.line : 0, column: loc ? loc.column + 1 : 0 };
}
class Analyzer {
    api;
    filePath;
    options;
    findings = [];
    seen = new Set();
    cleared = new Set();
    everGuarded = new Set();
    fieldTaint = new Map();
    localFns = new Map();
    reportedOrigins = new Set();
    bindings = new Map();
    bindingSeq = 0;
    callDepth = 0;
    analysedWithTaint = new Set();
    patch121;
    patch1215;
    patch1217;
    forever;
    widgetOf = new Map();
    tableFields = new Map();
    animationOwner = new Map();
    loopCounters = new Set();
    unprotected = new Set();
    scriptGuarded = new Map();
    hookedHandlers = new Set();
    hookedHandlerNames = new Set();
    stringConst = new Map();
    fieldGuids = new Map();
    handledGuidCalls = new WeakSet();
    guardArgDepth = 0;
    fileLocals = new Set();
    nsLocal = null;
    fnDepth = 0;
    summaryOnly;
    probingSummary = false;
    activeProbeParam = null;
    probeSinks = [];
    probeCallEdges = [];
    probeReturnParamFlow = new Map();
    probeReturnCallEdges = [];
    exportedTopFields = new Map();
    exportedRuntimeFields = new Map();
    runtimeFieldTaint = new Map();
    importedFns;
    exportedFns = new Map();
    constructor({ api, filePath, options }) {
        this.api = api;
        this.filePath = filePath;
        this.options = options;
        this.patch121 = patchAtLeast(options.patch, '12.1');
        this.patch1215 = patchAtLeast(options.patch, '12.1.5');
        this.patch1217 = patchAtLeast(options.patch, '12.1.7');
        this.forever = options.flavour === 'forever';
        this.summaryOnly = options.summaryOnly === true;
        this.importedFns = options.importedFns instanceof Map ? options.importedFns : new Map();
    }
    // ---------------------------------------------------------------- findings
    report(ruleId, node, message, { severity, taint } = {}) {
        if (this.probingSummary) {
            if (taint && taint.paramIndex === this.activeProbeParam) {
                const p = pos(node);
                this.probeSinks.push({
                    ruleId,
                    op: SINK_OP_LABELS[ruleId] ?? 'forbidden operation',
                    file: this.filePath,
                    line: p.line,
                });
            }
            return;
        }
        if (this.summaryOnly)
            return;
        const rule = RULES[ruleId];
        let sev = severity ?? rule.severity;
        if (taint && taint.kind === 'conditional') {
            if (this.options.conditional === 'off')
                return;
            if (this.options.conditional === 'warn' && sev === 'error')
                sev = 'warning';
        }
        const patchBreaking = ruleId === 'WSL012' || ruleId === 'WSL013';
        if (taint && taint.kind === 'secret' && sev === 'error' && !this.options.strict && !patchBreaking) {
            sev = 'warning';
        }
        if (this.options.disable.has(ruleId))
            return;
        const p = pos(node);
        const key = `${ruleId}:${p.line}:${p.column}`;
        if (this.seen.has(key))
            return;
        this.seen.add(key);
        if (taint && taint.bindingId != null)
            this.reportedOrigins.add(taint.bindingId);
        this.findings.push({
            file: this.filePath,
            line: p.line,
            column: p.column,
            severity: sev,
            ruleId,
            message,
            api: taint ? taint.origin : null,
            conditions: taint && taint.conditions ? taint.conditions : null,
        });
    }
    describe(taint) {
        if (!taint)
            return 'a secret value';
        const name = taint.label ? `'${taint.label}' ` : '';
        if (taint.category === 'aura') {
            return `${name}derives from ${taint.origin}(), secret in 12.1 while auras are secret (combat, encounters, M+, PvP); ${AURA_SUGGESTION}`;
        }
        if (taint.category === 'identity') {
            return `${name}derives from ${taint.origin}(), whose returns are secret in 12.1 while the unit's identity is secret`;
        }
        if (taint.kind === 'conditional') {
            const why = taint.conditions && taint.conditions.length ? taint.conditions.join(', ') : 'a runtime restriction';
            return `${name}derives from ${taint.origin}() (conditionally secret: ${why})`;
        }
        const sourceTag = taint.empirical ? 'confirmed secret by probe matrix' : 'SecretReturns=true';
        return `${name}derives from ${taint.origin}() (${sourceTag})`;
    }
    // ------------------------------------------------------------------ paths
    pathOf(node) {
        if (!node)
            return null;
        if (node.type === 'Identifier')
            return node.name;
        if (node.type === 'MemberExpression') {
            const base = this.pathOf(node.base);
            return base ? `${base}.${node.identifier.name}` : null;
        }
        if (node.type === 'IndexExpression') {
            const base = this.pathOf(node.base);
            const key = stringValue(node.index);
            return base && key !== null ? `${base}.${key}` : null;
        }
        return null;
    }
    isCleared(path) {
        if (!path)
            return false;
        if (this.cleared.has(path))
            return true;
        for (const p of this.cleared)
            if (path.startsWith(p + '.'))
                return true;
        return false;
    }
    // ------------------------------------------------------------------ taint
    makeTaint({ kind, origin, type, conditions, structure, label, bindingId, container, category, empirical, }) {
        return {
            kind,
            origin,
            type: type ?? null,
            conditions: conditions ?? null,
            structure: structure ?? null,
            container: container === true,
            category: category ?? null,
            empirical: empirical ?? null,
            label: label ?? null,
            bindingId: bindingId ?? null,
        };
    }
    ruleFor(defaultId, taint) {
        return taint && taint.category ? CATEGORY_RULES[taint.category] : defaultId;
    }
    calleeName(node) {
        const base = node.base;
        if (!base)
            return null;
        if (base.type === 'Identifier')
            return { name: base.name, method: false };
        if (base.type === 'MemberExpression') {
            if (base.indexer === ':') {
                return { name: base.identifier.name, method: true, recvPath: this.pathOf(base.base) };
            }
            const path = this.pathOf(base);
            return path ? { name: path, method: false } : { name: base.identifier.name, method: false };
        }
        return null;
    }
    resolveCalleeCanonical(callee) {
        if (!callee)
            return null;
        if (callee.method) {
            return callee.recvPath ? this.canonicalizePath(`${callee.recvPath}.${callee.name}`) : null;
        }
        return this.canonicalizePath(callee.name);
    }
    importedFnSummary(node) {
        if (!this.importedFns.size)
            return null;
        const callee = this.calleeName(node);
        if (!callee)
            return null;
        if (!callee.method && this.localFns.has(callee.name))
            return null;
        const canonical = this.resolveCalleeCanonical(callee);
        if (!canonical)
            return null;
        const summary = this.importedFns.get(canonical);
        return summary ? { summary, callee, canonical } : null;
    }
    callArgsOf(node) {
        if (node.type === 'CallExpression')
            return node.arguments || [];
        return [node.argument];
    }
    callSummaryReturnTaint(node, index, scope) {
        const hit = this.importedFnSummary(node);
        if (!hit)
            return null;
        const { summary, callee } = hit;
        const baseRet = summary.secretReturns && summary.secretReturns[index];
        let out = baseRet ? { ...baseRet, label: null } : null;
        const paramIndices = summary.paramToReturn && summary.paramToReturn[index];
        if (paramIndices && paramIndices.length) {
            const args = this.callArgsOf(node);
            for (const paramIdx of paramIndices) {
                const argIdx = mapParamToArg(paramIdx, callee.method, summary.method);
                if (argIdx < 0 || argIdx >= args.length)
                    continue;
                const argTaint = this.taintOf(args[argIdx], scope);
                if (argTaint)
                    out = out ? joinTaint(out, argTaint) : { ...argTaint, label: null };
            }
        }
        return out;
    }
    apiEntry(name) {
        if (!name || this.localFns.has(name))
            return null;
        return Object.prototype.hasOwnProperty.call(this.api.functions, name) ? this.api.functions[name] : null;
    }
    returnTaint(name, entry, index, node) {
        const ret = entry.returns && entry.returns[index] ? entry.returns[index] : null;
        if (this.patch121) {
            if (AURA_SECRET_APIS.has(name)) {
                return this.makeTaint({ kind: 'secret', origin: name, type: ret ? ret.type : null, category: 'aura' });
            }
            if (IDENTITY_SECRET_APIS.has(name) && !this.selfExempt(name, node)) {
                return this.makeTaint({ kind: 'secret', origin: name, type: ret ? ret.type : null, category: 'identity' });
            }
        }
        if (ret && ret.neverSecret)
            return null;
        const type = ret ? ret.type : null;
        const structure = type && this.api.structures[type] ? type : null;
        const explicit = entry.returns && entry.returns.some((r) => r.secretValue);
        const empirical = entry.empirical ?? null;
        if (entry.secretReturns && (!explicit || (ret && ret.secretValue))) {
            if (structure)
                return this.makeTaint({ kind: 'secret', origin: name, type, structure, container: true, empirical });
            return this.makeTaint({ kind: 'secret', origin: name, type, empirical });
        }
        if (entry.conditional) {
            if (structure) {
                return this.makeTaint({
                    kind: 'conditional',
                    origin: name,
                    type,
                    structure,
                    conditions: entry.conditional,
                    container: true,
                    empirical,
                });
            }
            return this.makeTaint({ kind: 'conditional', origin: name, type, conditions: entry.conditional, empirical });
        }
        if (ret && ret.conditionalSecret) {
            return this.makeTaint({
                kind: 'conditional',
                origin: name,
                type,
                conditions: ['ConditionalSecret'],
            });
        }
        return null;
    }
    taintOf(node, scope) {
        if (!node)
            return null;
        switch (node.type) {
            case 'Identifier': {
                if (this.isCleared(node.name))
                    return null;
                const t = scope.get(node.name) ??
                    this.fieldTaint.get(node.name) ??
                    (this.fnDepth > 0 ? this.runtimeFieldTaint.get(node.name) : null) ??
                    null;
                return t ? { ...t, label: node.name } : null;
            }
            case 'MemberExpression':
            case 'IndexExpression': {
                const path = this.pathOf(node);
                if (path && this.isCleared(path))
                    return null;
                if (path && this.fieldTaint.has(path)) {
                    const t = this.fieldTaint.get(path);
                    return t ? { ...t, label: path } : null;
                }
                if (path && this.fnDepth > 0 && this.runtimeFieldTaint.has(path)) {
                    const t = this.runtimeFieldTaint.get(path);
                    return t ? { ...t, label: path } : null;
                }
                const baseTaint = this.taintOf(node.base, scope);
                if (!baseTaint)
                    return null;
                const field = node.type === 'MemberExpression' ? node.identifier.name : stringValue(node.index);
                if (baseTaint.structure && field) {
                    const struct = this.api.structures[baseTaint.structure];
                    const meta = struct && struct.fields ? struct.fields[field] : null;
                    if (meta && meta.neverSecret)
                        return null;
                    if (!meta)
                        return null;
                    const inner = meta.type && this.api.structures[meta.type] ? meta.type : null;
                    return this.makeTaint({
                        kind: meta.secretValue ? 'secret' : baseTaint.kind,
                        origin: baseTaint.origin,
                        type: meta.type,
                        structure: inner,
                        conditions: baseTaint.conditions,
                        label: path,
                        bindingId: baseTaint.bindingId,
                    });
                }
                if (baseTaint.container)
                    return null;
                return { ...baseTaint, label: path ?? baseTaint.label };
            }
            case 'CallExpression':
            case 'StringCallExpression':
            case 'TableCallExpression': {
                const callee = this.calleeName(node);
                if (!callee)
                    return null;
                if (!callee.method &&
                    callee.name === 'tostring' &&
                    node.type === 'CallExpression' &&
                    node.arguments.length) {
                    return this.taintOf(node.arguments[0], scope);
                }
                if (SCRUBBERS.has(callee.name) || ALLOWED_SINKS.has(callee.name))
                    return null;
                if (!callee.method) {
                    const entry = this.apiEntry(callee.name);
                    if (entry)
                        return this.returnTaint(callee.name, entry, 0, node);
                    const local = this.localFns.get(callee.name);
                    if (local && local.secretReturns && local.secretReturns[0]) {
                        return { ...local.secretReturns[0], label: null };
                    }
                }
                return this.callSummaryReturnTaint(node, 0, scope);
            }
            case 'BinaryExpression':
                if (node.operator === '..') {
                    return this.taintOf(node.left, scope) ?? this.taintOf(node.right, scope);
                }
                return null;
            case 'LogicalExpression':
                return this.taintOf(node.left, scope) ?? this.taintOf(node.right, scope);
            default:
                return null;
        }
    }
    // ----------------------------------------------------------------- guards
    guardShape(callee) {
        if (!callee)
            return null;
        const bare = callee.name.includes('.') ? callee.name.slice(callee.name.lastIndexOf('.') + 1) : callee.name;
        if (this.options.secretGuards.has(bare))
            return { safeWhen: false, prefix: false };
        if (this.options.accessGuards.has(bare))
            return { safeWhen: true, prefix: false };
        return guardByName(callee.name);
    }
    guardsOf(node, scope) {
        const empty = { whenTrue: [], whenFalse: [] };
        if (!node)
            return empty;
        if (node.type === 'UnaryExpression' && node.operator === 'not') {
            const inner = this.guardsOf(node.argument, scope);
            return { whenTrue: inner.whenFalse, whenFalse: inner.whenTrue };
        }
        if (node.type === 'LogicalExpression') {
            const l = this.guardsOf(node.left, scope);
            const r = this.guardsOf(node.right, scope);
            if (node.operator === 'and')
                return { whenTrue: [...l.whenTrue, ...r.whenTrue], whenFalse: [] };
            return { whenTrue: [], whenFalse: [...l.whenFalse, ...r.whenFalse] };
        }
        if (node.type === 'BinaryExpression' && (node.operator === '==' || node.operator === '~=')) {
            const inner = this.guardsOf(node.left, scope);
            const rhs = node.right;
            const isFalse = rhs && (rhs.type === 'BooleanLiteral' ? rhs.value === false : rhs.type === 'NilLiteral');
            const flip = (node.operator === '==') === isFalse ? false : true;
            return flip ? inner : { whenTrue: inner.whenFalse, whenFalse: inner.whenTrue };
        }
        if (node.type === 'CallExpression') {
            const callee = this.calleeName(node);
            if (!callee)
                return empty;
            if (callee.method && callee.name === 'IsProtected') {
                const recv = node.base.type === 'MemberExpression' ? this.pathOf(node.base.base) : null;
                return recv ? { whenTrue: [], whenFalse: [{ path: recv, prefix: false, set: 'unprotected' }] } : empty;
            }
            if (callee.method && callee.name === 'HasScript') {
                const s = stringValue(node.arguments[0]);
                const recv = node.base.type === 'MemberExpression' ? this.pathOf(node.base.base) : null;
                if (s && recv)
                    return { whenTrue: [{ path: recv, prefix: false, set: 'script:' + s }], whenFalse: [] };
                return empty;
            }
            const g = this.guardShape(callee);
            if (!g)
                return empty;
            const paths = node.arguments.map((a) => this.pathOf(a)).filter((p) => Boolean(p));
            if (!paths.length && callee.method) {
                const recv = node.base.type === 'MemberExpression' ? this.pathOf(node.base.base) : null;
                if (recv)
                    paths.push(recv);
            }
            if (!paths.length)
                return empty;
            for (const p of [...paths]) {
                const root = p.split('.')[0];
                if (root === p)
                    continue;
                const t = scope.get(root);
                if (t && t.category)
                    paths.push(root);
            }
            const marks = paths.map((p) => ({ path: p, prefix: g.prefix }));
            return g.safeWhen ? { whenTrue: marks, whenFalse: [] } : { whenTrue: [], whenFalse: marks };
        }
        return empty;
    }
    applyGuards(marks) {
        const added = [];
        for (const m of marks) {
            if (typeof m.set === 'string' && m.set.startsWith('script:')) {
                const script = m.set.slice(7);
                let names = this.scriptGuarded.get(m.path);
                if (!names) {
                    names = new Set();
                    this.scriptGuarded.set(m.path, names);
                }
                if (!names.has(script)) {
                    names.add(script);
                    added.push({ map: this.scriptGuarded, path: m.path, script });
                }
                continue;
            }
            const set = m.set === 'unprotected' ? this.unprotected : this.cleared;
            if (!set.has(m.path)) {
                set.add(m.path);
                added.push({ set, path: m.path });
            }
        }
        return added;
    }
    releaseGuards(added) {
        for (const a of added) {
            if (a.map) {
                const names = a.map.get(a.path);
                if (names) {
                    names.delete(a.script);
                    if (!names.size)
                        a.map.delete(a.path);
                }
                continue;
            }
            a.set.delete(a.path);
        }
    }
    guardsSomewhere(path) {
        if (this.everGuarded.has(path))
            return true;
        for (const p of this.everGuarded) {
            if (path.startsWith(p + '.') || p.startsWith(path + '.'))
                return true;
        }
        return false;
    }
    // -------------------------------------------------------------- traversal
    run(ast) {
        this.everGuarded = new Set();
        this.collectGuardedPaths(ast);
        this.collectFileLocals(ast);
        this.importLocalized(this.options.imports, this.widgetOf);
        this.importLocalized(this.options.importedFields, this.fieldTaint);
        this.importLocalized(this.options.runtimeFields, this.runtimeFieldTaint);
        const scope = new Scope(null);
        this.hoistLocalFunctions(ast.body);
        if (this.patch1215)
            this.collectCooldownHooks(ast);
        this.block(ast.body, scope);
        if (!this.summaryOnly)
            this.reportUnguarded();
        this.findings.sort((a, b) => a.line - b.line || a.column - b.column || a.ruleId.localeCompare(b.ruleId));
        return this.findings;
    }
    collectFileLocals(root) {
        const isVararg = (n) => Boolean(n && n.type === 'VarargLiteral');
        const isSelect2 = (n) => Boolean(n &&
            n.type === 'CallExpression' &&
            n.base.type === 'Identifier' &&
            n.base.name === 'select' &&
            n.arguments.length === 2 &&
            n.arguments[0].type === 'NumericLiteral' &&
            n.arguments[0].value === 2 &&
            isVararg(n.arguments[1]));
        for (const stmt of root.body) {
            if (stmt.type !== 'LocalStatement')
                continue;
            stmt.variables.forEach((v, i) => {
                const init = stmt.init ? stmt.init[i] : null;
                if (v.type !== 'Identifier' || this.nsLocal)
                    return;
                if ((i === 1 && isVararg(stmt.init[0])) || isSelect2(init))
                    this.nsLocal = v.name;
            });
        }
        walk(root, (n) => {
            if (n.type === 'LocalStatement') {
                for (const v of n.variables)
                    if (v.type === 'Identifier')
                        this.fileLocals.add(v.name);
            }
            else if (n.type === 'FunctionDeclaration') {
                if (n.isLocal && n.identifier && n.identifier.type === 'Identifier')
                    this.fileLocals.add(n.identifier.name);
                for (const prm of n.parameters || [])
                    if (prm.type === 'Identifier')
                        this.fileLocals.add(prm.name);
            }
            else if (n.type === 'ForNumericStatement') {
                this.fileLocals.add(n.variable.name);
            }
            else if (n.type === 'ForGenericStatement') {
                for (const v of n.variables)
                    this.fileLocals.add(v.name);
            }
        });
    }
    canonicalizePath(path) {
        if (!path)
            return null;
        const [root, ...rest] = path.split('.');
        if (root === '_G' && rest.length)
            return rest.join('.');
        if (this.nsLocal && root === this.nsLocal && rest.length)
            return [NS_ROOT, ...rest].join('.');
        if (!this.fileLocals.has(root))
            return path;
        return null;
    }
    localizePath(canonical) {
        if (!canonical)
            return null;
        const [root, ...rest] = canonical.split('.');
        if (root === NS_ROOT)
            return this.nsLocal ? [this.nsLocal, ...rest].join('.') : null;
        if (!this.fileLocals.has(root))
            return canonical;
        return null;
    }
    importLocalized(entries, targetMap) {
        for (const [path, value] of entries ?? []) {
            const local = this.localizePath(path);
            if (local && value != null)
                targetMap.set(local, value);
        }
    }
    exportWidgets() {
        const out = [];
        for (const [path, kind] of this.widgetOf) {
            const canonical = this.canonicalizePath(path);
            if (canonical)
                out.push([canonical, kind]);
        }
        return out;
    }
    collectGuardedPaths(root) {
        walk(root, (node) => {
            if (node.type !== 'CallExpression')
                return;
            for (const p of this.guardedPathsOf(node))
                this.everGuarded.add(p);
        });
    }
    guardedPathsOf(node) {
        const callee = this.calleeName(node);
        if (!callee)
            return [];
        if (!this.guardShape(callee) && !(!callee.method && SCRUBBERS.has(callee.name)))
            return [];
        const paths = node.arguments.map((a) => this.pathOf(a)).filter((p) => Boolean(p));
        if (paths.length || !callee.method)
            return paths;
        const recv = node.base.type === 'MemberExpression' ? this.pathOf(node.base.base) : null;
        return recv ? [recv] : [];
    }
    hoistLocalFunctions(body) {
        for (const stmt of body) {
            if (stmt.type === 'FunctionDeclaration' && stmt.identifier) {
                const name = this.pathOf(stmt.identifier);
                if (name)
                    this.localFns.set(name, { node: stmt, secretReturns: null });
            }
            else if (stmt.type === 'LocalStatement') {
                stmt.variables.forEach((v, i) => {
                    const init = stmt.init && stmt.init[i];
                    if (init && init.type === 'FunctionDeclaration') {
                        this.localFns.set(v.name, { node: init, secretReturns: null });
                    }
                });
            }
        }
    }
    block(body, scope) {
        const added = [];
        for (const stmt of body) {
            const trailing = this.statement(stmt, scope);
            if (trailing && trailing.length)
                added.push(...this.applyGuards(trailing));
        }
        this.releaseGuards(added);
    }
    statement(stmt, scope) {
        switch (stmt.type) {
            case 'LocalStatement':
                return this.assignment(stmt, scope, true);
            case 'AssignmentStatement':
                return this.assignment(stmt, scope, false);
            case 'CallStatement': {
                this.evaluate(stmt.expression, scope);
                const call = stmt.expression;
                if (call && call.type === 'CallExpression') {
                    const callee = this.calleeName(call);
                    if (callee && !callee.method && SCRUBBERS.has(callee.name)) {
                        return call.arguments
                            .map((a) => this.pathOf(a))
                            .filter((p) => Boolean(p))
                            .map((path) => ({ path, prefix: true }));
                    }
                }
                return null;
            }
            case 'IfStatement':
                return this.ifStatement(stmt, scope);
            case 'WhileStatement': {
                this.booleanContext(stmt.condition, scope);
                this.evaluate(stmt.condition, scope);
                const g = this.guardsOf(stmt.condition, scope);
                const added = this.applyGuards(g.whenTrue);
                this.block(stmt.body, new Scope(scope));
                this.releaseGuards(added);
                return null;
            }
            case 'RepeatStatement':
                this.block(stmt.body, new Scope(scope));
                this.booleanContext(stmt.condition, scope);
                this.evaluate(stmt.condition, scope);
                return null;
            case 'DoStatement':
                this.block(stmt.body, new Scope(scope));
                return null;
            case 'ReturnStatement':
                (stmt.arguments || []).forEach((a, idx) => {
                    this.evaluate(a, scope);
                    const t = this.taintOf(a, scope);
                    this.markUse(t, true);
                    if (this.probingSummary && this.activeProbeParam !== null) {
                        if (t && t.paramIndex === this.activeProbeParam) {
                            let set = this.probeReturnParamFlow.get(idx);
                            if (!set) {
                                set = new Set();
                                this.probeReturnParamFlow.set(idx, set);
                            }
                            set.add(this.activeProbeParam);
                        }
                        if (a && (a.type === 'CallExpression' || a.type === 'StringCallExpression' || a.type === 'TableCallExpression')) {
                            const callee = this.calleeName(a);
                            const canonical = this.resolveCalleeCanonical(callee);
                            if (callee && canonical && !this.apiEntry(callee.name)) {
                                const callArgs = this.callArgsOf(a);
                                callArgs.forEach((ca, argIdx) => {
                                    const ct = this.taintOf(ca, scope);
                                    if (ct && ct.paramIndex === this.activeProbeParam) {
                                        this.probeReturnCallEdges.push({
                                            retIndex: idx,
                                            callee: canonical,
                                            calleeRetIndex: 0,
                                            callIsMethod: callee.method,
                                            argIndex: argIdx,
                                            callerParam: this.activeProbeParam,
                                        });
                                    }
                                });
                            }
                        }
                    }
                });
                return null;
            case 'ForNumericStatement': {
                this.evaluate(stmt.start, scope);
                this.evaluate(stmt.end, scope);
                if (stmt.step)
                    this.evaluate(stmt.step, scope);
                const inner = new Scope(scope);
                inner.declare(stmt.variable.name, null);
                const counter = !this.loopCounters.has(stmt.variable.name);
                if (counter)
                    this.loopCounters.add(stmt.variable.name);
                this.block(stmt.body, inner);
                if (counter)
                    this.loopCounters.delete(stmt.variable.name);
                return null;
            }
            case 'ForGenericStatement': {
                for (const it of stmt.iterators)
                    this.evaluate(it, scope);
                const inner = new Scope(scope);
                for (const v of stmt.variables)
                    inner.declare(v.name, null);
                this.block(stmt.body, inner);
                return null;
            }
            case 'FunctionDeclaration': {
                this.functionBody(stmt, scope, []);
                if (this.summaryOnly && !this.probingSummary && stmt.identifier && !stmt.isLocal) {
                    const isColon = stmt.identifier.type === 'MemberExpression' && stmt.identifier.indexer === ':';
                    const rawName = this.pathOf(stmt.identifier);
                    const canonical = this.canonicalizePath(rawName);
                    if (canonical)
                        this.summarizeExportedFunction(stmt, rawName, canonical, isColon, scope);
                }
                return null;
            }
            case 'BreakStatement':
            case 'LabelStatement':
            case 'GotoStatement':
                return null;
            default: {
                const expr = stmt.expression;
                if (expr)
                    this.evaluate(expr, scope);
                return null;
            }
        }
    }
    ifStatement(stmt, scope) {
        let earlyExit = null;
        for (const clause of stmt.clauses) {
            if (clause.condition) {
                this.booleanContext(clause.condition, scope);
                this.evaluate(clause.condition, scope);
            }
            const g = clause.condition ? this.guardsOf(clause.condition, scope) : { whenTrue: [], whenFalse: [] };
            const marks = clause.type === 'ElseClause' ? this.elseGuards(stmt) : g.whenTrue;
            const added = this.applyGuards(marks);
            this.block(clause.body, new Scope(scope));
            this.releaseGuards(added);
            if (clause.condition && clause.type === 'IfClause' && stmt.clauses.length === 1 && exits(clause.body)) {
                earlyExit = g.whenFalse;
            }
        }
        return earlyExit;
    }
    elseGuards(stmt) {
        const marks = [];
        for (const c of stmt.clauses) {
            if (!c.condition)
                continue;
            marks.push(...this.guardsOf(c.condition, new Scope(null)).whenFalse);
        }
        return marks;
    }
    assignment(stmt, scope, isLocal) {
        const targets = stmt.variables;
        const inits = stmt.init || [];
        const splitTables = new Map();
        if (this.patch1217 && inits.length) {
            inits.forEach((init, i) => {
                const table = this.guidSplitTable(init, scope);
                if (table)
                    splitTables.set(i, table);
            });
            const last = inits[inits.length - 1];
            if (last && (last.type === 'CallExpression' || last.type === 'StringCallExpression')) {
                const targetNames = targets
                    .slice(inits.length - 1)
                    .map((t) => (t.type === 'Identifier' ? t.name : this.pathOf(t) ?? '<field>'));
                const callee = this.calleeName(last);
                if (callee && !callee.method && callee.name === 'select' && last.type === 'CallExpression') {
                    this.checkSelectGuidSplit(last.arguments, scope, targetNames);
                }
                else {
                    this.checkGuidCall(last, scope, targetNames);
                }
            }
        }
        for (const init of inits)
            if (init.type !== 'FunctionDeclaration')
                this.evaluate(init, scope);
        if (!isLocal) {
            for (const t of targets) {
                if (t.type === 'MemberExpression' || t.type === 'IndexExpression') {
                    const baseTaint = this.taintOf(t.base, scope);
                    if (baseTaint && !baseTaint.container && !baseTaint.structure) {
                        this.report(this.ruleFor('WSL005', baseTaint), t, `indexed assignment on a secret value: ${this.describe(baseTaint)}`, {
                            taint: baseTaint,
                        });
                    }
                    if (t.type === 'IndexExpression') {
                        const keyTaint = this.taintOf(t.index, scope);
                        if (keyTaint) {
                            this.report(this.ruleFor('WSL005', keyTaint), t.index, `secret value used as a table key: ${this.describe(keyTaint)}`, {
                                taint: keyTaint,
                            });
                        }
                    }
                }
            }
        }
        targets.forEach((target, i) => {
            let taint = null;
            if (i < inits.length - 1 || inits.length === targets.length) {
                const init = inits[i];
                if (init && init.type === 'FunctionDeclaration') {
                    const name = target.type === 'Identifier' ? target.name : this.pathOf(target);
                    if (name)
                        this.localFns.set(name, { node: init, secretReturns: null });
                    this.functionBody(init, scope, [], name);
                    if (this.summaryOnly && !this.probingSummary && !isLocal && name) {
                        const canonical = this.canonicalizePath(name);
                        if (canonical)
                            this.summarizeExportedFunction(init, name, canonical, false, scope);
                    }
                    taint = null;
                }
                else {
                    taint = init ? this.taintOf(init, scope) : null;
                }
            }
            else if (inits.length) {
                const last = inits[inits.length - 1];
                const offset = i - (inits.length - 1);
                taint = this.multiReturnTaint(last, offset, scope);
            }
            if (taint) {
                taint = { ...taint, bindingId: this.bindingSeq++ };
                this.bindings.set(taint.bindingId, { taint, node: target, uses: 0, unverified: 0 });
            }
            if (target.type === 'Identifier') {
                if (isLocal)
                    scope.declare(target.name, taint);
                else
                    scope.set(target.name, taint);
                this.cleared.delete(target.name);
                if (!isLocal && !this.probingSummary) {
                    this.recordExportedField(target.name, taint);
                }
            }
            else {
                const path = this.pathOf(target);
                if (path) {
                    if (taint)
                        this.fieldTaint.set(path, taint);
                    else
                        this.fieldTaint.delete(path);
                    this.cleared.delete(path);
                    if (!this.probingSummary)
                        this.recordExportedField(path, taint);
                }
            }
            if (this.patch1217) {
                const init = i < inits.length ? inits[i] : null;
                const guidOrigin = splitTables.get(i) ?? (init && init.type !== 'FunctionDeclaration' ? this.guidOriginOf(init, scope) : null);
                if (target.type === 'Identifier') {
                    scope.setGuid(target.name, guidOrigin);
                }
                else {
                    const path = this.pathOf(target);
                    if (path) {
                        if (guidOrigin)
                            this.fieldGuids.set(path, guidOrigin);
                        else
                            this.fieldGuids.delete(path);
                    }
                }
            }
            this.trackPatchState(target, i < inits.length ? inits[i] : null, scope);
        });
        return null;
    }
    multiReturnTaint(node, index, scope) {
        if (index === 0)
            return this.taintOf(node, scope);
        if (!node || node.type !== 'CallExpression')
            return null;
        const callee = this.calleeName(node);
        if (!callee || callee.method)
            return null;
        if (callee.name === 'pcall' || callee.name === 'xpcall') {
            const wrappedFn = node.arguments[0];
            if (!wrappedFn)
                return null;
            const wrappedCallee = this.calleeName({ base: wrappedFn });
            if (!wrappedCallee || wrappedCallee.method)
                return null;
            const wrappedEntry = this.apiEntry(wrappedCallee.name);
            if (wrappedEntry)
                return this.returnTaint(wrappedCallee.name, wrappedEntry, index - 1, wrappedFn);
            const wrappedLocal = this.localFns.get(wrappedCallee.name);
            if (wrappedLocal && wrappedLocal.secretReturns && wrappedLocal.secretReturns[index - 1]) {
                return { ...wrappedLocal.secretReturns[index - 1], label: null };
            }
            const canonical = this.resolveCalleeCanonical(wrappedCallee);
            const wrappedSummary = canonical ? this.importedFns.get(canonical) : null;
            if (wrappedSummary && wrappedSummary.secretReturns && wrappedSummary.secretReturns[index - 1]) {
                return { ...wrappedSummary.secretReturns[index - 1], label: null };
            }
            return null;
        }
        const entry = this.apiEntry(callee.name);
        if (entry)
            return this.returnTaint(callee.name, entry, index, node);
        const local = this.localFns.get(callee.name);
        if (local && local.secretReturns && local.secretReturns[index]) {
            return { ...local.secretReturns[index], label: null };
        }
        return this.callSummaryReturnTaint(node, index, scope);
    }
    evaluate(node, scope) {
        if (!node || typeof node !== 'object')
            return;
        switch (node.type) {
            case 'BinaryExpression': {
                this.evaluate(node.left, scope);
                this.evaluate(node.right, scope);
                const lt = this.taintOf(node.left, scope);
                const rt = this.taintOf(node.right, scope);
                const t = lt ?? rt;
                if (!t)
                    return;
                if (ARITHMETIC.has(node.operator)) {
                    this.report(this.ruleFor('WSL001', t), lt ? node.left : node.right, `arithmetic on a secret value: ${this.describe(t)}`, { taint: t });
                    if (lt && rt)
                        this.markReported(rt);
                }
                else if (RELATIONAL.has(node.operator)) {
                    const other = lt ? node.right : node.left;
                    if (!(other && other.type === 'NilLiteral')) {
                        this.report(this.ruleFor('WSL002', t), lt ? node.left : node.right, `comparison of a secret value: ${this.describe(t)}`, { taint: t });
                        if (lt && rt)
                            this.markReported(rt);
                    }
                }
                else if (node.operator === '..') {
                    this.markUse(lt, true);
                    this.markUse(rt, true);
                }
                return;
            }
            case 'LogicalExpression': {
                this.booleanContext(node.left, scope);
                this.evaluate(node.left, scope);
                const g = this.guardsOf(node.left, scope);
                const added = this.applyGuards(node.operator === 'and' ? g.whenTrue : g.whenFalse);
                this.evaluate(node.right, scope);
                this.releaseGuards(added);
                return;
            }
            case 'UnaryExpression': {
                this.evaluate(node.argument, scope);
                const t = this.taintOf(node.argument, scope);
                if (!t)
                    return;
                if (node.operator === '#') {
                    this.report(this.ruleFor('WSL004', t), node.argument, `length operator (#) on a secret value: ${this.describe(t)}`, { taint: t });
                }
                else if (node.operator === '-') {
                    this.report(this.ruleFor('WSL001', t), node.argument, `arithmetic on a secret value: ${this.describe(t)}`, { taint: t });
                }
                else if (node.operator === 'not') {
                    this.booleanTest(node.argument, t);
                }
                return;
            }
            case 'MemberExpression':
            case 'IndexExpression': {
                this.evaluate(node.base, scope);
                if (node.type === 'IndexExpression')
                    this.evaluate(node.index, scope);
                const baseTaint = this.taintOf(node.base, scope);
                if (baseTaint && !baseTaint.container && !baseTaint.structure) {
                    if (baseTaint.category && this.guardArgDepth > 0) {
                        this.markUse(baseTaint, true);
                    }
                    else {
                        this.report(this.ruleFor('WSL005', baseTaint), node, `indexed access on a secret value: ${this.describe(baseTaint)}`, {
                            taint: baseTaint,
                        });
                    }
                }
                if (node.type === 'IndexExpression') {
                    const keyTaint = this.taintOf(node.index, scope);
                    if (keyTaint) {
                        this.report(this.ruleFor('WSL005', keyTaint), node.index, `secret value used as a table key: ${this.describe(keyTaint)}`, {
                            taint: keyTaint,
                        });
                    }
                    if (this.patch1217 && node.index.type === 'NumericLiteral' && GUID_OBFUSCATED_FIELDS.has(node.index.value)) {
                        const table = this.guidRecordOf(node.base, scope);
                        if (table && typeof table === 'object')
                            this.reportGuid(node, table.origin, table.via);
                    }
                }
                return;
            }
            case 'TableConstructorExpression':
                for (const f of node.fields) {
                    if (f.type === 'TableKey') {
                        this.evaluate(f.key, scope);
                        const kt = this.taintOf(f.key, scope);
                        if (kt) {
                            this.report('WSL005', f.key, `secret value used as a table key: ${this.describe(kt)}`, { taint: kt });
                        }
                    }
                    if (f.value) {
                        this.evaluate(f.value, scope);
                        this.markUse(this.taintOf(f.value, scope), true);
                    }
                }
                return;
            case 'FunctionDeclaration':
                this.functionBody(node, scope, []);
                return;
            case 'CallExpression':
            case 'StringCallExpression':
            case 'TableCallExpression':
                this.call(node, scope);
                return;
            default:
                return;
        }
    }
    call(node, scope) {
        const args = node.type === 'CallExpression' ? node.arguments : [node.argument];
        const callee = this.calleeName(node);
        if (node.base && (node.base.type === 'Identifier' || node.base.type === 'MemberExpression' || node.base.type === 'IndexExpression')) {
            const baseIsMethod = node.base.type === 'MemberExpression' && node.base.indexer === ':';
            const target = baseIsMethod ? node.base.base : node.base;
            const t = baseIsMethod ? null : this.taintOf(target, scope);
            if (t && !t.container) {
                this.report(this.ruleFor('WSL003', t), node.base, `call of a secret value as-if it were a function: ${this.describe(t)}`, {
                    taint: t,
                });
            }
            if (baseIsMethod)
                this.evaluate(node.base.base, scope);
            else if (node.base.type !== 'Identifier')
                this.evaluate(node.base, scope);
        }
        const buttonParams = this.patch121 ? this.tagInitializeFrameParams(callee, args) : [];
        if (this.patch1217 && callee && !callee.method && callee.name === 'select') {
            this.checkSelectGuidSplit(args, scope);
        }
        const guardCall = Boolean(callee && (this.guardShape(callee) || (!callee.method && SCRUBBERS.has(callee.name))));
        if (guardCall)
            this.guardArgDepth += 1;
        for (const a of args)
            this.evaluate(a, scope);
        if (guardCall)
            this.guardArgDepth -= 1;
        for (const p of buttonParams)
            this.widgetOf.delete(p);
        if (!callee)
            return;
        const name = callee.name;
        if (this.patch1217)
            this.checkGuidCall(node, scope, null);
        if (name === 'RegisterEvent' || name === 'RegisterUnitEvent') {
            for (const a of args) {
                const s = stringValue(a);
                if (s && COMBAT_LOG_EVENTS.has(s)) {
                    this.report('WSL008', a, `${s} errors when registered in 12.0; ${COMBAT_LOG_REPLACEMENT}`);
                }
            }
        }
        const recvNode = callee.method && node.base && node.base.type === 'MemberExpression' ? node.base.base : null;
        const widgetType = recvNode ? this.widgetKindOf(recvNode, scope) : null;
        if (this.patch121) {
            if (!callee.method) {
                const removed = REMOVED_CALLS[name];
                if (removed && !(this.forever && foreverHas(name)))
                    this.report(removed.ruleId, node, removed.message);
                if (name === 'CreateFrame')
                    this.checkCreateFrameTemplates(args);
                if (AURA_ERRORING_CALLS.has(name)) {
                    this.report('WSL018', node, `${name}() reaches aura data by index, slot or instance id, which Lua errors while auras are secret (combat, encounters, M+, PvP); ${AURA_SUGGESTION}`);
                }
            }
            else {
                const recv = recvNode ? this.pathOf(recvNode) : null;
                const aspectMethods = widgetType ? FORBIDDEN_ASPECT_METHODS[widgetType] : null;
                const forbidden = aspectMethods ? aspectMethods[name] : null;
                if (forbidden) {
                    this.report('WSL017', node, `${forbidden.verb} on an ${widgetType} is disallowed by its ${forbidden.aspect} forbidden aspect: ${recv}:${name}()`);
                }
                if (name === 'HookScript' || name === 'SetScript') {
                    const s = stringValue(args[0]);
                    if (s && REMOVED_SCRIPTS.has(s)) {
                        const guarded = recv ? this.scriptGuarded.get(recv) : null;
                        if (!(guarded && guarded.has(s))) {
                            this.report('WSL023', args[0], `${s} was removed with the Midnight tooltip rewrite, so ${name} errors on it; guard with HasScript or migrate to TooltipDataProcessor.AddCallback`);
                        }
                    }
                }
                if (this.patch1215) {
                    this.applyPandemicAspects(name, args);
                    this.check1215(node, name, recvNode, widgetType, args, scope);
                }
            }
        }
        const argTaints = args.map((a) => this.taintOf(a, scope));
        if (this.patch121 && !callee.method && ITERATORS.has(name)) {
            for (let i = 0; i < args.length; i++) {
                const t = argTaints[i];
                if (t && t.category) {
                    this.report(CATEGORY_RULES[t.category], args[i], `iteration with ${name}() over a secret value: ${this.describe(t)}`, { taint: t });
                }
            }
        }
        if (!callee.method && SCRUBBERS.has(name)) {
            for (const t of argTaints)
                this.markUse(t, true);
            return;
        }
        if (ALLOWED_SINKS.has(name) || this.guardShape(callee)) {
            for (const t of argTaints)
                this.markUse(t, true);
            return;
        }
        const entry = callee.method ? null : this.apiEntry(name);
        const methodSystem = callee.method ? this.methodSystemOf(widgetType) : null;
        const methodSecretArgs = methodSystem ? this.methodSecretArguments(methodSystem, name) : null;
        const intlMethod = !callee.method
            ? name.startsWith('C_Intl.')
                ? name.slice(7)
                : entry && entry.viaNamespace === 'C_Intl'
                    ? name
                    : null
            : null;
        if (entry || methodSecretArgs !== null || (this.patch1217 && intlMethod !== null && !this.localFns.has(name))) {
            if (entry && this.patch121)
                this.checkRenamedStructFields(entry, args);
            if (entry && this.patch1215)
                this.checkTransliterator(entry, name, args, argTaints);
            let sa = entry ? entry.secretArguments : methodSecretArgs;
            if (intlMethod !== null && !this.localFns.has(name)) {
                if (this.patch1217) {
                    if (C_INTL_1217_SECRET_ALLOWED.has(intlMethod))
                        sa = 'AllowedWhenTainted';
                    else if (sa !== 'NotAllowed')
                        sa = 'AllowedWhenUntainted';
                }
                else if (this.patch1215 && intlMethod !== 'CreateLocaleContext') {
                    if (sa === 'AllowedWhenUntainted')
                        sa = 'AllowedWhenTainted';
                }
            }
            const intl1217Removed = this.patch1217 &&
                intlMethod !== null &&
                intlMethod !== 'CreateLocaleContext' &&
                !C_INTL_1217_SECRET_ALLOWED.has(intlMethod);
            const displayName = callee.method && callee.recvPath ? `${callee.recvPath}:${name}` : name;
            this.checkSecretArguments(displayName, sa, args, argTaints, intl1217Removed ? intlMethod : null);
            return;
        }
        const local = !callee.method ? this.localFns.get(name) : null;
        if (local) {
            this.crossBoundary(local, name, args, argTaints, scope);
            return;
        }
        if (this.probingSummary && this.activeProbeParam !== null) {
            const canonical = this.resolveCalleeCanonical(callee);
            if (canonical) {
                argTaints.forEach((t, argIdx) => {
                    if (t && t.paramIndex === this.activeProbeParam) {
                        this.probeCallEdges.push({
                            callee: canonical,
                            callIsMethod: callee.method,
                            argIndex: argIdx,
                            callerParam: this.activeProbeParam,
                        });
                    }
                });
            }
            for (const t of argTaints)
                this.markUse(t, false);
            return;
        }
        const imported = this.importedFnSummary(node);
        if (imported) {
            this.applyImportedFnEffects(imported.summary, imported.callee, args, argTaints);
            return;
        }
        for (const t of argTaints)
            this.markUse(t, false);
    }
    checkSecretArguments(displayName, secretArgs, args, argTaints, intl1217RemovedMethod) {
        for (let i = 0; i < args.length; i++) {
            const t = argTaints[i];
            if (!t || t.container)
                continue;
            if (secretArgs === 'NotAllowed') {
                this.report('WSL006', args[i], `secret value passed to ${displayName}(), which is documented SecretArguments = "NotAllowed": ${this.describe(t)}`, { taint: t });
            }
            else if (secretArgs === 'AllowedWhenUntainted') {
                const why = intl1217RemovedMethod
                    ? `where Patch 12.1.7 removed secret-value support from C_Intl.${intl1217RemovedMethod} (only ${C_INTL_1217_ALLOWED_LIST} accept secrets)`
                    : `which is documented SecretArguments = "AllowedWhenUntainted" and addon code is always tainted`;
                this.report('WSL006', args[i], `secret value passed to ${displayName}(), ${why}: ${this.describe(t)}`, { taint: t });
            }
            else {
                this.markUse(t, true);
            }
        }
    }
    // ----------------------------------------------------------- patch 12.1.5 checks
    constString(node) {
        if (!node)
            return null;
        const lit = stringValue(node);
        if (lit !== null)
            return lit;
        if (node.type === 'NumericLiteral')
            return String(node.value);
        if (node.type === 'Identifier' && this.loopCounters.has(node.name))
            return '1';
        if (node.type === 'BinaryExpression' && node.operator === '..') {
            const left = this.constString(node.left);
            const right = this.constString(node.right);
            return left !== null && right !== null ? left + right : null;
        }
        const path = node.type === 'Identifier' ? node.name : this.pathOf(node);
        return path && this.stringConst.has(path) ? this.stringConst.get(path) : null;
    }
    globalName(node) {
        if (!node)
            return null;
        if (node.type === 'Identifier')
            return node.name;
        const viaG = (node.type === 'IndexExpression' || node.type === 'MemberExpression') &&
            node.base.type === 'Identifier' &&
            node.base.name === '_G';
        if (!viaG)
            return null;
        return node.type === 'MemberExpression' ? node.identifier.name : this.constString(node.index);
    }
    curveKindFrom(node) {
        if (node.type !== 'CallExpression')
            return null;
        const callee = this.calleeName(node);
        if (!callee || callee.method || this.localFns.has(callee.name))
            return null;
        return Object.prototype.hasOwnProperty.call(CURVE_FACTORIES, callee.name) ? CURVE_FACTORIES[callee.name] : null;
    }
    methodSystemOf(kind) {
        if (!kind)
            return null;
        if (Object.prototype.hasOwnProperty.call(ANIMATION_SYSTEMS, kind))
            return ANIMATION_SYSTEMS[kind];
        if (kind === 'ProtectedCooldown' || kind === 'HookedCooldown')
            return COOLDOWN_SYSTEM;
        if (this.api.widgets && Object.prototype.hasOwnProperty.call(this.api.widgets, kind))
            return kind;
        if (Object.prototype.hasOwnProperty.call(CURVE_METHOD_SECRET_ARGUMENTS, kind))
            return kind;
        return null;
    }
    methodSecretArguments(system, name) {
        const widgetMeta = this.widgetMethod(system, name);
        if (widgetMeta && widgetMeta.secretArguments)
            return widgetMeta.secretArguments;
        const fnEntry = Object.prototype.hasOwnProperty.call(this.api.functions, name) ? this.api.functions[name] : null;
        if (fnEntry && fnEntry.system === system && fnEntry.secretArguments)
            return fnEntry.secretArguments;
        const fallback = Object.prototype.hasOwnProperty.call(CURVE_METHOD_SECRET_ARGUMENTS, system)
            ? CURVE_METHOD_SECRET_ARGUMENTS[system]
            : null;
        return fallback && Object.prototype.hasOwnProperty.call(fallback, name) ? fallback[name] : null;
    }
    widgetKindOf(node, scope) {
        if (!node)
            return null;
        const path = this.pathOf(node);
        if (path && this.widgetOf.has(path))
            return this.widgetOf.get(path);
        const curve = this.curveKindFrom(node);
        if (curve)
            return curve;
        if (!this.patch1215)
            return null;
        if (node.type === 'Identifier' && scope && scope.lookupScope(node.name))
            return null;
        const global = this.globalName(node);
        if (global && PROTECTED_COOLDOWN_GLOBAL.test(global))
            return 'ProtectedCooldown';
        if (global && PROTECTED_BUTTON_GLOBAL.test(global))
            return 'ProtectedButton';
        if (node.type === 'MemberExpression' && COOLDOWN_FIELDS.has(node.identifier.name)) {
            if (this.widgetKindOf(node.base, scope) === 'ProtectedButton')
                return 'ProtectedCooldown';
        }
        return null;
    }
    widgetMethod(system, name) {
        const bucket = this.api.widgets ? this.api.widgets[system] : null;
        return bucket && Object.prototype.hasOwnProperty.call(bucket, name) ? bucket[name] : null;
    }
    createFrameKind(args) {
        const frameType = stringValue(args[0]);
        if (frameType && ASPECT_FRAME_TYPES.has(frameType))
            return frameType;
        if (!this.patch1215 || frameType !== 'Cooldown')
            return null;
        const templates = this.constString(args[3]);
        const secure = Boolean(templates && templates.split(',').some((t) => isProtectedTemplate(t.trim())));
        return secure ? 'ProtectedCooldown' : null;
    }
    animationKindFrom(node, scope) {
        const callee = this.calleeName(node);
        if (!callee || !callee.method)
            return null;
        const produced = ANIMATION_FACTORIES[callee.name];
        if (!produced)
            return null;
        const receiverKind = node.base.type === 'MemberExpression' ? this.widgetKindOf(node.base.base, scope) : null;
        return receiverKind && PANDEMIC_KINDS.has(receiverKind) ? `Pandemic${produced}` : produced;
    }
    collectCooldownHooks(root) {
        const inits = new Map();
        walk(root, (n) => {
            if (n.type !== 'LocalStatement')
                return;
            n.variables.forEach((v, i) => {
                if (v.type === 'Identifier' && n.init && n.init[i])
                    inits.set(v.name, n.init[i]);
            });
        });
        const cooldownLike = (node) => {
            if (!node)
                return false;
            const global = this.globalName(node);
            if (global && PROTECTED_COOLDOWN_GLOBAL.test(global))
                return true;
            const init = node.type === 'Identifier' ? inits.get(node.name) : node;
            if (!init || init.type !== 'CallExpression')
                return false;
            const callee = this.calleeName(init);
            return !!callee && !callee.method && callee.name === 'CreateFrame' && stringValue(init.arguments[0]) === 'Cooldown';
        };
        const hooksCooldowns = (target, seen = new Set()) => {
            if (!target)
                return false;
            if (target.type === 'Identifier' && inits.has(target.name)) {
                if (seen.has(target.name))
                    return false;
                seen.add(target.name);
                return hooksCooldowns(inits.get(target.name), seen);
            }
            if (target.type === 'MemberExpression' && target.identifier.name === '__index' && target.base.type === 'CallExpression') {
                const callee = this.calleeName(target.base);
                return !!callee && !callee.method && callee.name === 'getmetatable' && cooldownLike(target.base.arguments[0]);
            }
            const global = this.globalName(target);
            return !!global && PROTECTED_COOLDOWN_GLOBAL.test(global);
        };
        walk(root, (n) => {
            if (n.type !== 'CallExpression' || n.arguments.length < 3)
                return;
            const callee = this.calleeName(n);
            if (!callee || callee.method || callee.name !== 'hooksecurefunc')
                return;
            if (!hooksCooldowns(n.arguments[0]))
                return;
            const handler = n.arguments[2];
            if (handler.type === 'FunctionDeclaration')
                this.hookedHandlers.add(handler);
            else {
                const name = this.pathOf(handler);
                if (name)
                    this.hookedHandlerNames.add(name);
            }
        });
    }
    hookedSelfOf(fnNode) {
        const byName = fnNode.identifier ? this.pathOf(fnNode.identifier) : null;
        if (!this.hookedHandlers.has(fnNode) && !(byName && this.hookedHandlerNames.has(byName)))
            return null;
        if (fnNode.identifier && fnNode.identifier.type === 'MemberExpression' && fnNode.identifier.indexer === ':')
            return 'self';
        const first = (fnNode.parameters || [])[0];
        return first && first.type === 'Identifier' ? first.name : null;
    }
    applyPandemicAspects(name, args) {
        if (!PANDEMIC_ANIMATION_METHODS.has(name))
            return;
        for (const a of args) {
            const group = this.pathOf(a);
            if (!group)
                continue;
            this.widgetOf.set(group, 'PandemicAnimationGroup');
            for (const [child, owner] of this.animationOwner) {
                if (owner === group && this.widgetOf.get(child) === 'Animation') {
                    this.widgetOf.set(child, 'PandemicAnimation');
                }
            }
        }
    }
    check1215(node, name, recvNode, kind, args, scope) {
        if (!kind)
            return;
        const recv = this.pathOf(recvNode) ?? (this.globalName(recvNode) ? '_G[...]' : null);
        const callee = recv ? `${recv}:${name}` : name;
        if (kind === 'ProtectedCooldown' || kind === 'HookedCooldown') {
            const meta = this.widgetMethod(COOLDOWN_SYSTEM, name);
            if (!meta || !meta.protected || (recv && this.unprotected.has(recv)))
                return;
            const why = kind === 'HookedCooldown'
                ? `runs in a handler hooksecurefunc installed on the Cooldown widget type, so it runs for the protected action-button cooldowns too, where tainted code cannot call it in 12.1.5; ${HOOK_SUGGESTION}`
                : `cannot be called from tainted code in 12.1.5 because the cooldown frame itself is protected; ${COOLDOWN_SUGGESTION}`;
            this.report('WSL021', node, `${callee}() ${why}`);
            return;
        }
        const system = ANIMATION_SYSTEMS[kind];
        const meta = system ? this.widgetMethod(system, name) : null;
        for (const check of (meta && meta.aspects) || []) {
            const rule = NEW_ASPECT_RULES[check.aspect];
            if (!rule)
                continue;
            if (check.argument === 'self') {
                if (!PANDEMIC_KINDS.has(kind))
                    continue;
                this.report(rule.ruleId, node, `${rule.verb} ${describeAnimation(kind)} is disallowed by its ${check.aspect} forbidden aspect: ${callee}()`);
                continue;
            }
            const argNode = check.index !== undefined ? args[check.index] : undefined;
            const argKind = argNode ? this.widgetKindOf(argNode, scope) : null;
            if (!argKind || !PANDEMIC_KINDS.has(argKind))
                continue;
            this.report(rule.ruleId, argNode, `${rule.argVerb} ${describeAnimation(argKind)} is disallowed by its ${check.aspect} forbidden aspect: ` +
                `${callee}(${this.pathOf(argNode) ?? ''})`);
        }
    }
    checkTransliterator(entry, name, args, argTaints) {
        if (!entry.preconditions || !entry.preconditions.includes(TRANSLITERATOR_PRECONDITION))
            return;
        const t = argTaints[0];
        const id = this.constString(args[1]);
        const refused = t && !t.container && id !== null ? refusedTransliterator(id) : null;
        if (!refused)
            return;
        const pre = (this.api.preconditions && this.api.preconditions[TRANSLITERATOR_PRECONDITION]) || {
            failureMode: null,
            documentation: null,
        };
        this.report('WSL022', args[1], `${name}() refuses the ${refused} transliterator ('${id}') for secret text from tainted code and returns ` +
            `nothing (${TRANSLITERATOR_PRECONDITION}, FailureMode ${pre.failureMode ?? 'ReturnNothing'}): ${this.describe(t)}`, { taint: t });
    }
    // ----------------------------------------------------------- patch 12.1.7 checks
    guidOriginOf(node, scope) {
        if (!node)
            return null;
        if (node.type === 'Identifier' || node.type === 'MemberExpression' || node.type === 'IndexExpression') {
            const record = this.guidRecordOf(node, scope);
            return typeof record === 'string' ? record : null;
        }
        if (node.type === 'LogicalExpression') {
            return this.guidOriginOf(node.left, scope) ?? this.guidOriginOf(node.right, scope);
        }
        if (node.type === 'CallExpression' || node.type === 'StringCallExpression') {
            const callee = this.calleeName(node);
            if (!callee || callee.method || callee.name !== 'UnitGUID' || this.localFns.has('UnitGUID'))
                return null;
            const args = node.type === 'CallExpression' ? node.arguments : [node.argument];
            const unit = this.constString(args[0]);
            if (unit !== null && isPlayerOnlyUnitToken(unit))
                return null;
            return unit !== null ? `UnitGUID('${unit}')` : 'UnitGUID()';
        }
        return null;
    }
    guidRecordOf(node, scope) {
        if (node.type === 'Identifier')
            return scope.guid(node.name) ?? this.fieldGuids.get(node.name) ?? null;
        const path = this.pathOf(node);
        return path ? this.fieldGuids.get(path) ?? null : null;
    }
    guidSplitTable(init, scope) {
        if (!init || init.type !== 'TableConstructorExpression' || init.fields.length !== 1)
            return null;
        const field = init.fields[0];
        if (field.type !== 'TableValue' || field.value.type !== 'CallExpression')
            return null;
        const call = field.value;
        const callee = this.calleeName(call);
        if (!callee || callee.method || !GUID_SPLIT_CALLS.has(callee.name) || this.localFns.has(callee.name))
            return null;
        const delim = this.constString(call.arguments[0]);
        const origin = delim !== null && delim.includes('-') ? this.guidOriginOf(call.arguments[1], scope) : null;
        if (!origin)
            return null;
        this.handledGuidCalls.add(call);
        return { origin, via: callee.name };
    }
    checkSelectGuidSplit(args, scope, targetNames = null) {
        const inner = args[1];
        if (!inner || inner.type !== 'CallExpression')
            return;
        const innerCallee = this.calleeName(inner);
        if (!innerCallee || innerCallee.method || !GUID_SPLIT_CALLS.has(innerCallee.name))
            return;
        if (this.constString(args[0]) === '#') {
            this.handledGuidCalls.add(inner);
            return;
        }
        if (!args[0] || args[0].type !== 'NumericLiteral')
            return;
        const k = args[0].value;
        if (!Number.isInteger(k) || k < 1)
            return;
        this.checkGuidCall(inner, scope, [...Array(k - 1).fill('_'), ...(targetNames ?? ['selected'])]);
    }
    checkGuidCall(node, scope, targetNames) {
        if (!node || (node.type !== 'CallExpression' && node.type !== 'StringCallExpression'))
            return;
        if (this.handledGuidCalls.has(node))
            return;
        const callee = this.calleeName(node);
        if (!callee)
            return;
        const args = node.type === 'CallExpression' ? node.arguments || [] : [node.argument];
        let origin = null;
        let label = callee.name;
        if (!callee.method && GUID_SPLIT_CALLS.has(callee.name) && !this.localFns.has(callee.name)) {
            const delim = this.constString(args[0]);
            if (delim === null || !delim.includes('-'))
                return;
            origin = this.guidOriginOf(args[1], scope);
            if (!origin)
                return;
            if (targetNames !== null)
                this.handledGuidCalls.add(node);
            const readsObfuscated = !targetNames ||
                targetNames.some((name, idx) => name !== '_' && GUID_OBFUSCATED_FIELDS.has(idx + 1));
            if (!readsObfuscated)
                return;
        }
        else {
            const isMethodMatch = callee.method && callee.name === 'match';
            const isFuncMatch = !callee.method && GUID_MATCH_CALLS.has(callee.name) && !this.localFns.has(callee.name);
            if (!isMethodMatch && !isFuncMatch)
                return;
            const guidNode = isMethodMatch ? (node.base.type === 'MemberExpression' ? node.base.base : null) : args[0];
            const patNode = isMethodMatch ? args[0] : args[1];
            origin = this.guidOriginOf(guidNode, scope);
            if (!origin)
                return;
            const pattern = this.constString(patNode);
            if (pattern === null)
                return;
            if (targetNames !== null)
                this.handledGuidCalls.add(node);
            if (!guidMatchCapturesRealm(pattern, targetNames))
                return;
            if (isMethodMatch)
                label = 'match';
        }
        this.reportGuid(node, origin, label);
    }
    reportGuid(node, origin, via) {
        this.report('WSL024', node, `parsing a realm or server ID from ${origin} with ${via}() returns obfuscated values in Patch 12.1.7+ for creature, vehicle, pet, and gameobject GUIDs (only player, party, and raid GUIDs keep real realm IDs)`);
    }
    // ------------------------------------------------------------- patch 12.1 checks
    selfExempt(name, node) {
        const arg = node.type === 'CallExpression' && Array.isArray(node.arguments) ? node.arguments[0] : null;
        let token = stringValue(arg);
        if (token === null && arg && arg.type === 'Identifier') {
            token = this.stringConst.has(arg.name) ? this.stringConst.get(arg.name) : null;
        }
        if (token === null)
            return false;
        if (AURA_STATE_IDENTITY_APIS.has(name))
            return SELF_EXEMPT_TOKENS.has(token);
        return token === 'player';
    }
    tagInitializeFrameParams(callee, args) {
        if (!callee || !callee.method || !AURA_GROUP_METHODS.has(callee.name))
            return [];
        const tagged = [];
        for (const a of args) {
            if (!a || a.type !== 'TableConstructorExpression')
                continue;
            for (const f of a.fields) {
                if (f.type !== 'TableKeyString' || f.key.name !== 'initializeFrame')
                    continue;
                if (!f.value || f.value.type !== 'FunctionDeclaration')
                    continue;
                const p = f.value.parameters && f.value.parameters[0];
                if (p && p.type === 'Identifier' && !this.widgetOf.has(p.name)) {
                    this.widgetOf.set(p.name, 'AuraButton');
                    tagged.push(p.name);
                }
            }
        }
        return tagged;
    }
    checkCreateFrameTemplates(args) {
        for (const a of args) {
            const s = stringValue(a);
            if (!s || !s.includes(REMOVED_TEMPLATE))
                continue;
            if (s.split(',').some((part) => part.trim() === REMOVED_TEMPLATE)) {
                this.report('WSL014', a, REMOVED_TEMPLATE_MESSAGE);
            }
        }
    }
    checkRenamedStructFields(entry, args) {
        const docArgs = entry.args || [];
        for (let i = 0; i < args.length && i < docArgs.length; i++) {
            const docType = docArgs[i] && docArgs[i].type;
            const struct = docType ? this.api.structures[docType] : null;
            if (!struct || !struct.fields)
                continue;
            const arg = args[i];
            const passed = arg.type === 'TableConstructorExpression'
                ? constructorFields(arg)
                : arg.type === 'Identifier'
                    ? this.tableFields.get(arg.name)
                    : null;
            if (!passed)
                continue;
            for (const [oldField, newField] of Object.entries(RENAMED_STRUCT_FIELDS)) {
                if (!Object.prototype.hasOwnProperty.call(struct.fields, newField))
                    continue;
                const keyNode = passed.get(oldField);
                if (keyNode) {
                    this.report('WSL016', keyNode, `${oldField} was removed from ${docType} in 12.1 and is silently ignored (the cooldown swipe never shows); rename it to ${newField}, or move to an AuraContainer, which sources private auras too`);
                }
            }
        }
    }
    trackPatchState(target, init, scope) {
        const path = target.type === 'Identifier' ? target.name : this.pathOf(target);
        if (!path)
            return;
        if (this.patch121 && target.type === 'MemberExpression') {
            const basePath = this.pathOf(target.base);
            const fields = basePath ? this.tableFields.get(basePath) : undefined;
            if (fields)
                fields.set(target.identifier.name, target);
        }
        this.widgetOf.delete(path);
        if (this.patch121) {
            this.tableFields.delete(path);
            this.stringConst.delete(path);
            this.animationOwner.delete(path);
        }
        if (!init)
            return;
        if (this.patch121) {
            const constant = this.constString(init);
            if (constant !== null) {
                this.stringConst.set(path, constant);
                return;
            }
            if (init.type === 'TableConstructorExpression') {
                this.tableFields.set(path, constructorFields(init));
                return;
            }
        }
        if (init.type === 'CallExpression') {
            const curve = this.curveKindFrom(init);
            if (curve) {
                this.widgetOf.set(path, curve);
                return;
            }
            if (!this.patch121)
                return;
            const callee = this.calleeName(init);
            if (callee && !callee.method && callee.name === 'CreateFrame') {
                const kind = this.createFrameKind(init.arguments);
                if (kind)
                    this.widgetOf.set(path, kind);
                return;
            }
            if (this.patch1215) {
                const animation = this.animationKindFrom(init, scope);
                if (animation) {
                    this.widgetOf.set(path, animation);
                    const owner = init.base.type === 'MemberExpression' ? this.pathOf(init.base.base) : null;
                    if (owner && animation.endsWith('Animation'))
                        this.animationOwner.set(path, owner);
                }
            }
            return;
        }
        const from = this.widgetKindOf(init, scope);
        if (from)
            this.widgetOf.set(path, from);
    }
    crossBoundary(local, name, args, argTaints, scope) {
        const tainted = argTaints.map((t, i) => (t ? i : -1)).filter((i) => i >= 0);
        if (!tainted.length)
            return;
        if (this.callDepth >= 1) {
            for (const i of tainted)
                this.markUse(argTaints[i], false);
            return;
        }
        const sig = `${name}:${tainted.join(',')}`;
        const before = this.findings.length;
        let paramBindings = new Map();
        if (!this.analysedWithTaint.has(sig)) {
            this.analysedWithTaint.add(sig);
            this.callDepth += 1;
            paramBindings = this.functionBody(local.node, scope, tainted.map((i) => ({ index: i, taint: argTaints[i] })));
            this.callDepth -= 1;
        }
        const produced = this.findings.length > before;
        const params = local.node.parameters || [];
        for (const i of tainted) {
            const t = argTaints[i];
            if (produced) {
                this.markReported(t);
                continue;
            }
            const p = params[i];
            const guarded = p && p.type === 'Identifier' ? guardsParamIn(this, local.node, p.name) : false;
            const inner = paramBindings.get(i);
            const escapes = inner ? inner.unverified > 0 : false;
            if (guarded || !escapes) {
                this.markUse(t, true);
            }
            else {
                this.report('WSL009', args[i], `secret value crosses into ${name}() with no guard on parameter ${p && p.type === 'Identifier' ? `'${p.name}'` : `#${i + 1}`}: ${this.describe(t)}`, { taint: t });
            }
        }
    }
    functionBody(fnNode, scope, taintedParams, fnName = null) {
        const inner = new Scope(scope);
        const params = fnNode.parameters || [];
        const paramBindings = new Map();
        const hookedSelf = this.hookedSelfOf(fnNode);
        if (hookedSelf)
            this.widgetOf.set(hookedSelf, 'HookedCooldown');
        const outerConsts = this.stringConst;
        this.stringConst = new Map(outerConsts);
        params.forEach((p, i) => {
            if (p.type !== 'Identifier')
                return;
            this.stringConst.delete(p.name);
            const hit = taintedParams.find((tp) => tp.index === i);
            if (!hit) {
                inner.declare(p.name, null);
                return;
            }
            const bindingId = this.bindingSeq++;
            const taint = { ...hit.taint, label: p.name, bindingId };
            const record = { taint, node: p, uses: 0, unverified: 0, isParam: true };
            this.bindings.set(bindingId, record);
            paramBindings.set(i, record);
            inner.declare(p.name, taint);
        });
        this.fnDepth += 1;
        this.hoistLocalFunctions(fnNode.body);
        this.block(fnNode.body, inner);
        this.fnDepth -= 1;
        this.stringConst = outerConsts;
        if (hookedSelf)
            this.widgetOf.delete(hookedSelf);
        if (!taintedParams.length && !this.probingSummary)
            this.recordReturnTaint(fnNode, inner, fnName);
        return paramBindings;
    }
    recordReturnTaint(fnNode, scope, fnName = null) {
        const name = fnName ?? (fnNode.identifier ? this.pathOf(fnNode.identifier) : null);
        if (!name)
            return;
        const rec = this.localFns.get(name);
        if (!rec)
            return;
        walk(fnNode.body, (n) => {
            if (n.type === 'FunctionDeclaration')
                return false;
            if (n.type !== 'ReturnStatement')
                return;
            (n.arguments || []).forEach((a, i) => {
                const t = this.taintOf(a, scope);
                if (t) {
                    if (!rec.secretReturns)
                        rec.secretReturns = [];
                    const joined = rec.secretReturns[i] ? joinTaint(rec.secretReturns[i], t) : t;
                    if (joined)
                        rec.secretReturns[i] = joined;
                }
            });
        });
    }
    // ------------------------------------------------ cross-file taint summaries
    recordExportedField(path, taint) {
        const canonical = this.canonicalizePath(path);
        if (!canonical)
            return;
        const bucket = this.fnDepth === 0 ? this.exportedTopFields : this.exportedRuntimeFields;
        if (taint) {
            const joined = joinTaint(bucket.get(canonical), taint);
            if (joined)
                bucket.set(canonical, joined);
        }
        else if (this.fnDepth === 0) {
            bucket.delete(canonical);
        }
    }
    summarizeExportedFunction(fnNode, rawName, canonicalName, isMethod, scope) {
        const params = (fnNode.parameters || []).map((p) => (p.type === 'Identifier' ? p.name : null));
        const localRec = rawName ? this.localFns.get(rawName) : null;
        const secretReturns = [];
        if (localRec && localRec.secretReturns) {
            localRec.secretReturns.forEach((t, i) => {
                if (t)
                    secretReturns[i] = detachTaint(t);
            });
        }
        const fieldReturnEdges = [];
        const returnEdges = [];
        walk(fnNode.body, (n) => {
            if (n.type === 'FunctionDeclaration')
                return false;
            if (n.type !== 'ReturnStatement')
                return;
            (n.arguments || []).forEach((a, idx) => {
                if (a.type === 'Identifier' || a.type === 'MemberExpression' || a.type === 'IndexExpression') {
                    const p = this.pathOf(a);
                    const canonField = p ? this.canonicalizePath(p) : null;
                    if (canonField)
                        fieldReturnEdges.push({ retIndex: idx, field: canonField });
                }
                else if (a.type === 'CallExpression' ||
                    a.type === 'StringCallExpression' ||
                    a.type === 'TableCallExpression') {
                    const callee = this.calleeName(a);
                    const canonCallee = this.resolveCalleeCanonical(callee);
                    if (callee && canonCallee && !this.apiEntry(callee.name)) {
                        returnEdges.push({
                            retIndex: idx,
                            callee: canonCallee,
                            calleeRetIndex: 0,
                            callIsMethod: callee.method,
                            argParamMap: [],
                        });
                    }
                }
            });
        });
        const paramToReturn = [];
        const paramEffects = [];
        const callEdges = [];
        const limit = Math.min(params.length, MAX_SUMMARY_PARAMS);
        for (let i = 0; i < limit; i++) {
            const pname = params[i];
            if (!pname) {
                paramEffects[i] = { guarded: false, sinks: [], escapes: false };
                continue;
            }
            const guarded = guardsParamIn(this, fnNode, pname);
            const savedFields = new Map(this.fieldTaint);
            const savedCleared = new Set(this.cleared);
            this.probingSummary = true;
            this.activeProbeParam = i;
            this.probeSinks = [];
            this.probeCallEdges = [];
            this.probeReturnParamFlow = new Map();
            this.probeReturnCallEdges = [];
            const probeTaint = {
                ...this.makeTaint({ kind: 'secret', origin: '__param__' }),
                paramIndex: i,
            };
            const bindings = this.functionBody(fnNode, scope.clone(), [{ index: i, taint: probeTaint }]);
            const sinks = [...this.probeSinks];
            const edges = [...this.probeCallEdges];
            const retFlow = this.probeReturnParamFlow;
            const retCallEdges = [...this.probeReturnCallEdges];
            this.probingSummary = false;
            this.activeProbeParam = null;
            this.probeSinks = [];
            this.probeCallEdges = [];
            this.probeReturnParamFlow = new Map();
            this.probeReturnCallEdges = [];
            this.fieldTaint = savedFields;
            this.cleared = savedCleared;
            for (const [retIdx, pSet] of retFlow) {
                const list = (paramToReturn[retIdx] ??= []);
                for (const p of pSet) {
                    if (!list.includes(p))
                        list.push(p);
                }
            }
            for (const re of retCallEdges) {
                returnEdges.push({
                    retIndex: re.retIndex,
                    callee: re.callee,
                    calleeRetIndex: re.calleeRetIndex,
                    callIsMethod: re.callIsMethod,
                    argParamMap: [{ argIndex: re.argIndex, callerParam: re.callerParam }],
                });
            }
            for (const ce of edges) {
                callEdges.push({
                    callee: ce.callee,
                    callIsMethod: ce.callIsMethod,
                    argParamMap: [{ argIndex: ce.argIndex, callerParam: ce.callerParam }],
                });
            }
            const rec = bindings.get(i);
            const escapes = !guarded && sinks.length === 0 && (rec ? rec.unverified > 0 : false);
            paramEffects[i] = { guarded, sinks, escapes };
        }
        this.exportedFns.set(canonicalName, {
            name: canonicalName,
            displayName: rawName ?? canonicalName,
            file: this.filePath,
            method: isMethod,
            params,
            secretReturns,
            paramToReturn,
            paramEffects,
            fieldReturnEdges,
            returnEdges,
            callEdges,
        });
    }
    applyImportedFnEffects(summary, callee, args, argTaints) {
        for (let i = 0; i < args.length; i++) {
            const t = argTaints[i];
            if (!t || t.container)
                continue;
            const paramIdx = mapArgToParam(i, callee.method, summary.method);
            const eff = paramIdx >= 0 ? summary.paramEffects[paramIdx] : null;
            if (!eff) {
                this.markUse(t, true);
                continue;
            }
            if (eff.sinks.length) {
                for (const sink of eff.sinks) {
                    this.report(this.ruleFor(sink.ruleId, t), args[i], `${sink.op} on a secret value inside ${summary.displayName}() (${sink.file}:${sink.line}): ${this.describe(t)}`, { taint: t });
                }
            }
            else if (eff.guarded) {
                this.markUse(t, true);
            }
            else if (eff.escapes) {
                const label = summary.params[paramIdx] ? `'${summary.params[paramIdx]}'` : `#${paramIdx + 1}`;
                this.report('WSL009', args[i], `secret value crosses into ${summary.displayName}() (${summary.file}) with no guard on parameter ${label}: ${this.describe(t)}`, { taint: t });
            }
            else {
                this.markUse(t, true);
            }
        }
    }
    // ---------------------------------------------------------- boolean tests
    booleanContext(node, scope) {
        if (!node)
            return;
        if (node.type === 'LogicalExpression') {
            this.booleanContext(node.left, scope);
            const g = this.guardsOf(node.left, scope);
            const added = this.applyGuards(node.operator === 'and' ? g.whenTrue : g.whenFalse);
            this.booleanContext(node.right, scope);
            this.releaseGuards(added);
            return;
        }
        if (node.type === 'UnaryExpression' && node.operator === 'not') {
            this.booleanContext(node.argument, scope);
            return;
        }
        if (node.type === 'BinaryExpression' || node.type === 'UnaryExpression')
            return;
        const t = this.taintOf(node, scope);
        if (t)
            this.booleanTest(node, t);
    }
    booleanTest(node, taint) {
        if (taint.container)
            return;
        if (taint.category === 'aura') {
            this.markUse(taint, true);
            return;
        }
        const sev = booleanTestSeverity(taint.type, this.api.structures);
        if (!sev) {
            this.markUse(taint, true);
            return;
        }
        const why = sev === 'error'
            ? `its documented return type is bool`
            : `its documented return type is unknown, so this may be a boolean secret`;
        this.report(this.ruleFor('WSL007', taint), node, `boolean test on a secret value (${why}): ${this.describe(taint)}`, {
            severity: sev,
            taint,
        });
    }
    // ------------------------------------------------------------- WSL010 bookkeeping
    markUse(taint, allowed) {
        if (!taint || taint.bindingId == null)
            return;
        const b = this.bindings.get(taint.bindingId);
        if (!b)
            return;
        b.uses += 1;
        if (!allowed)
            b.unverified += 1;
    }
    markReported(taint) {
        if (taint && taint.bindingId != null)
            this.reportedOrigins.add(taint.bindingId);
    }
    reportUnguarded() {
        if (this.options.disable.has('WSL010'))
            return;
        if (this.options.conditional === 'off')
            return;
        for (const [id, b] of this.bindings) {
            if (this.reportedOrigins.has(id))
                continue;
            if (b.isParam)
                continue;
            if (b.taint.kind !== 'conditional')
                continue;
            if (!b.unverified)
                continue;
            const label = b.node && b.node.type === 'Identifier' ? b.node.name : this.pathOf(b.node);
            if (label && this.guardsSomewhere(label))
                continue;
            const why = b.taint.conditions ? b.taint.conditions.join(', ') : 'a runtime restriction';
            this.report('WSL010', b.node, `${label ? `'${label}' ` : ''}derives from ${b.taint.origin}() which is secret while ${why} is active, and nothing in this scope guards it with issecretvalue/canaccessvalue`, { severity: 'warning' });
        }
    }
}
function guardsParamIn(analyzer, fnNode, paramName) {
    let found = false;
    walk(fnNode.body, (n) => {
        if (found)
            return false;
        if (n.type !== 'CallExpression')
            return;
        for (const p of analyzer.guardedPathsOf(n)) {
            if (p === paramName || p.startsWith(paramName + '.'))
                found = true;
        }
    });
    return found;
}
function describeAnimation(kind) {
    return kind === 'PandemicAnimation'
        ? 'an animation of a group registered with a Pandemic trigger'
        : 'an animation group registered with a Pandemic trigger';
}
function exits(body) {
    const last = body[body.length - 1];
    return !!last && (last.type === 'ReturnStatement' || last.type === 'BreakStatement');
}
function constructorFields(tableNode) {
    const fields = new Map();
    for (const f of tableNode.fields) {
        if (f.type === 'TableKeyString')
            fields.set(f.key.name, f.key);
        else if (f.type === 'TableKey') {
            const k = stringValue(f.key);
            if (k !== null)
                fields.set(k, f.key);
        }
    }
    return fields;
}
const INHERITS_ATTR = /\binherits\s*=\s*(["'])([^"']+)\1/gi;
/** Check .xml markup for templates 12.1 removed. */
export function analyzeXml(source, filePath, options = {}) {
    const disable = options.disable instanceof Set ? options.disable : new Set(options.disable ?? []);
    const patch = !options.patch || options.patch === 'auto' ? DEFAULT_PATCH : options.patch;
    if (!patchAtLeast(patch, '12.1'))
        return [];
    if (disable.has('WSL014'))
        return [];
    const findings = [];
    INHERITS_ATTR.lastIndex = 0;
    let m;
    while ((m = INHERITS_ATTR.exec(source)) !== null) {
        if (!m[2].split(',').some((t) => t.trim() === REMOVED_TEMPLATE))
            continue;
        const before = source.slice(0, m.index);
        const line = before.split('\n').length;
        findings.push({
            file: filePath,
            line,
            column: m.index - before.lastIndexOf('\n'),
            severity: RULES.WSL014.severity,
            ruleId: 'WSL014',
            message: REMOVED_TEMPLATE_MESSAGE,
            api: null,
            conditions: null,
        });
    }
    return findings;
}
/** Parse Lua source once (Lua 5.1 with 5.2 fallback for semicolon-after-break). */
export function parseLua(source, filePath = '<memory>', { ranges = false } = {}) {
    const parseOptions = { locations: true, ranges, comments: false, scope: false };
    try {
        return { ast: luaparse.parse(source, { ...parseOptions, luaVersion: '5.1' }), parseError: null };
    }
    catch {
        try {
            return { ast: luaparse.parse(source, { ...parseOptions, luaVersion: '5.2' }), parseError: null };
        }
        catch {
            let err = {};
            try {
                luaparse.parse(source, { ...parseOptions, luaVersion: '5.1' });
            }
            catch (e) {
                err = (e ?? {});
            }
            const line = err.line ?? (err.loc && err.loc.line) ?? 0;
            const column = typeof err.column === 'number' ? err.column + 1 : 0;
            return {
                ast: null,
                parseError: {
                    file: filePath,
                    line,
                    column,
                    message: String(err.message || err).replace(/^\[\d+:\d+\]\s*/, ''),
                },
            };
        }
    }
}
/** Analyse a pre-parsed Lua AST with optional cross-file imports and summary extraction. */
export function analyzeAst(ast, filePath, api, options = {}) {
    const opts = {
        conditional: options.conditional ?? 'off',
        disable: options.disable instanceof Set ? options.disable : new Set(options.disable ?? []),
        secretGuards: new Set(options.secretGuards ?? []),
        accessGuards: new Set(options.accessGuards ?? []),
        strict: options.strict === true,
        patch: !options.patch || options.patch === 'auto' ? DEFAULT_PATCH : options.patch,
        flavour: options.flavour ?? 'retail',
        imports: options.imports ?? [],
        importedFields: options.importedFields ?? [],
        runtimeFields: options.runtimeFields ?? [],
        importedFns: options.importedFns ?? new Map(),
        summaryOnly: options.summaryOnly === true,
    };
    const analyzer = new Analyzer({ api, filePath, options: opts });
    const findings = analyzer.run(ast);
    return {
        findings,
        exports: analyzer.exportWidgets(),
        fieldExports: [...analyzer.exportedTopFields.entries()],
        runtimeFieldExports: [...analyzer.exportedRuntimeFields.entries()],
        fnExports: [...analyzer.exportedFns.entries()],
        parseError: null,
    };
}
/** Analyse one Lua source file. */
export function analyzeSource(source, filePath, api, options = {}) {
    const { ast, parseError } = parseLua(source, filePath);
    if (parseError || !ast)
        return { findings: [], exports: [], parseError };
    const { findings, exports } = analyzeAst(ast, filePath, api, options);
    return { findings, exports, parseError: null };
}
