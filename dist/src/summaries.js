// Bounded taint lattice and cross-file function/effect summary solver.
//
// Lattice height is 2:
//   BOTTOM (null / clean, rank 0) < CONDITIONAL (rank 1) < SECRET (rank 2)
export const MAX_SUMMARY_PARAMS = 8;
const MAX_SINKS_PER_PARAM = 8;
const DEFAULT_MAX_ITERATIONS = 8;
export function taintRank(taint) {
    if (!taint)
        return 0;
    return taint.kind === 'secret' ? 2 : 1;
}
/** Strip file-local binding ids and variable labels before exporting a taint value. */
export function detachTaint(taint) {
    if (!taint)
        return null;
    return {
        kind: taint.kind,
        origin: taint.origin,
        type: taint.type ?? null,
        conditions: taint.conditions ? [...taint.conditions] : null,
        structure: taint.structure ?? null,
        container: taint.container === true,
        category: taint.category ?? null,
        empirical: taint.empirical ?? null,
        label: null,
        bindingId: null,
    };
}
/** Monotonic least upper bound on the bounded taint lattice. */
export function joinTaint(a, b) {
    if (!a)
        return detachTaint(b);
    if (!b)
        return detachTaint(a);
    const ra = taintRank(a);
    const rb = taintRank(b);
    if (ra > rb)
        return detachTaint(a);
    if (rb > ra)
        return detachTaint(b);
    const primary = !a.category && b.category ? b : a;
    const out = detachTaint(primary);
    if (out.kind === 'conditional') {
        const merged = new Set([...(a.conditions ?? []), ...(b.conditions ?? [])]);
        out.conditions = merged.size ? [...merged].sort() : null;
    }
    return out;
}
export function taintEquals(a, b) {
    if (a === b)
        return true;
    if (!a || !b)
        return false;
    if (a.kind !== b.kind ||
        a.origin !== b.origin ||
        a.type !== b.type ||
        a.structure !== b.structure ||
        a.container !== b.container ||
        a.category !== b.category) {
        return false;
    }
    const ca = a.conditions ?? [];
    const cb = b.conditions ?? [];
    if (ca.length !== cb.length)
        return false;
    for (let i = 0; i < ca.length; i++)
        if (ca[i] !== cb[i])
            return false;
    return true;
}
function mergeSinkList(target, incoming) {
    let changed = false;
    const seen = new Set(target.map((s) => `${s.ruleId}:${s.op}:${s.file}:${s.line}`));
    for (const s of incoming) {
        if (target.length >= MAX_SINKS_PER_PARAM)
            break;
        const key = `${s.ruleId}:${s.op}:${s.file}:${s.line}`;
        if (seen.has(key))
            continue;
        seen.add(key);
        target.push({ ...s });
        changed = true;
    }
    return changed;
}
function addNumber(arr, val) {
    if (arr.includes(val))
        return false;
    arr.push(val);
    arr.sort((x, y) => x - y);
    return true;
}
function resolveCalleeParam(entry, callIsMethod, calleeIsMethod) {
    if (entry.calleeArg !== undefined)
        return entry.calleeArg;
    const argIndex = entry.argIndex;
    if (argIndex === undefined)
        return -1;
    if (callIsMethod === calleeIsMethod)
        return argIndex;
    return callIsMethod ? argIndex + 1 : argIndex - 1;
}
/** Propagate cross-file taint and parameter-effect summaries to a bounded fixpoint. */
export function solveSummaries(fnSummaries, runtimeFields = new Map(), maxIterations = DEFAULT_MAX_ITERATIONS) {
    let iterations = 0;
    let converged = false;
    for (let iter = 0; iter < maxIterations; iter++) {
        iterations = iter + 1;
        let changed = false;
        for (const summary of fnSummaries.values()) {
            for (const edge of summary.fieldReturnEdges || []) {
                const fieldTaint = runtimeFields.get(edge.field);
                if (!fieldTaint)
                    continue;
                const prev = summary.secretReturns[edge.retIndex] ?? null;
                const next = joinTaint(prev, fieldTaint);
                if (!taintEquals(prev, next)) {
                    summary.secretReturns[edge.retIndex] = next;
                    changed = true;
                }
            }
            for (const edge of summary.returnEdges || []) {
                const callee = fnSummaries.get(edge.callee);
                if (!callee)
                    continue;
                const calleeRet = callee.secretReturns[edge.calleeRetIndex] ?? null;
                if (calleeRet) {
                    const prev = summary.secretReturns[edge.retIndex] ?? null;
                    const next = joinTaint(prev, calleeRet);
                    if (!taintEquals(prev, next)) {
                        summary.secretReturns[edge.retIndex] = next;
                        changed = true;
                    }
                }
                const calleeParamFlow = callee.paramToReturn[edge.calleeRetIndex] || [];
                if (calleeParamFlow.length && edge.argParamMap && edge.argParamMap.length) {
                    const retList = (summary.paramToReturn[edge.retIndex] ??= []);
                    for (const mapping of edge.argParamMap) {
                        const calleeParam = resolveCalleeParam(mapping, edge.callIsMethod === true, callee.method === true);
                        if (calleeParam >= 0 && calleeParamFlow.includes(calleeParam)) {
                            if (addNumber(retList, mapping.callerParam))
                                changed = true;
                        }
                    }
                }
            }
            for (const edge of summary.callEdges || []) {
                const callee = fnSummaries.get(edge.callee);
                if (!callee)
                    continue;
                for (const mapping of edge.argParamMap || []) {
                    const calleeParam = resolveCalleeParam(mapping, edge.callIsMethod === true, callee.method === true);
                    const callerEff = summary.paramEffects[mapping.callerParam];
                    const calleeEff = calleeParam >= 0 ? callee.paramEffects[calleeParam] : null;
                    if (!callerEff || !calleeEff)
                        continue;
                    if (calleeEff.sinks.length && mergeSinkList(callerEff.sinks, calleeEff.sinks)) {
                        changed = true;
                    }
                    if (calleeEff.escapes && !callerEff.guarded && !callerEff.escapes) {
                        callerEff.escapes = true;
                        changed = true;
                    }
                }
            }
        }
        if (!changed) {
            converged = true;
            break;
        }
    }
    return { iterations, converged };
}
