import type { LuaChunk, LuaIfStatementClause, LuaStatement } from './lua-ast.js';
export type PatchVersion = '12.0' | '12.1' | '12.1.5' | '12.1.7';
export type PatchOption = PatchVersion | 'auto';
export type GameMode = 'retail' | 'classic';
export type Flavour = 'retail' | 'forever';
export type ConditionalMode = 'off' | 'warn' | 'error';
export type Severity = 'error' | 'warning';
export type FormatKind = 'stylish' | 'json' | 'github';
export type RuleId = 'WSL001' | 'WSL002' | 'WSL003' | 'WSL004' | 'WSL005' | 'WSL006' | 'WSL007' | 'WSL008' | 'WSL009' | 'WSL010' | 'WSL012' | 'WSL013' | 'WSL014' | 'WSL015' | 'WSL016' | 'WSL017' | 'WSL018' | 'WSL019' | 'WSL020' | 'WSL021' | 'WSL022' | 'WSL023' | 'WSL024';
export type TaintKind = 'secret' | 'conditional';
export type TaintCategory = 'aura' | 'identity';
export interface EmpiricalMeta {
    verdict: string;
    secretCount: number;
    plainCount: number;
    restrictedPlainCount?: number;
    contexts: string[];
}
export interface Taint {
    kind: TaintKind;
    origin: string;
    type: string | null;
    conditions: string[] | null;
    structure: string | null;
    container: boolean;
    category: TaintCategory | null;
    empirical: EmpiricalMeta | null;
    label: string | null;
    bindingId: number | null;
    paramIndex?: number;
}
export interface Finding {
    file: string;
    line: number;
    column: number;
    severity: Severity;
    ruleId: RuleId;
    message: string;
    api: string | null;
    conditions: string[] | null;
}
export interface ParseError {
    file: string;
    line: number;
    column: number;
    message: string;
}
export interface ApiArgSpec {
    name: string | null;
    type: string | null;
    nilable: boolean;
}
export interface ApiReturnSpec {
    name: string | null;
    type: string | null;
    nilable: boolean;
    secretValue?: boolean;
    conditionalSecret?: boolean;
    neverSecret?: boolean;
}
export interface AspectCheck {
    aspect: string;
    argument: string;
    index?: number;
}
export interface ApiFunctionEntry {
    secretReturns: boolean;
    conditional: string[] | null;
    secretArguments: string | null;
    system: string | null;
    namespace: string | null;
    args: ApiArgSpec[];
    returns: ApiReturnSpec[];
    preconditions?: string[];
    viaNamespace?: string;
    empirical?: EmpiricalMeta;
}
export interface StructureFieldMeta {
    type: string | null;
    neverSecret?: boolean;
    conditionalSecret?: boolean;
    secretValue?: boolean;
}
export interface ApiStructureEntry {
    annotated: boolean;
    fields: Record<string, StructureFieldMeta>;
}
export interface WidgetMethodEntry {
    aspects?: AspectCheck[];
    protected?: boolean;
    secretArguments?: string | null;
}
export interface PreconditionEntry {
    failureMode: string | null;
    documentation: string | null;
}
export interface ApiSnapshot {
    source: string | null;
    ref?: string;
    patch: string | null;
    build: number | null;
    commit?: string | null;
    generated: string | null;
    files?: number | null;
    functionCount: number;
    structureCount?: number;
    secretReturnCount: number;
    conditionalCount: number;
    annotatedStructureCount?: number;
    functions: Record<string, ApiFunctionEntry>;
    structures: Record<string, ApiStructureEntry>;
    widgets: Record<string, Record<string, WidgetMethodEntry>>;
    preconditions: Record<string, PreconditionEntry>;
    failures?: Array<{
        file: string;
        error: string;
    }>;
}
export interface SnapshotSummary {
    source?: string | null;
    patch?: string | null;
    build?: number | null;
    generated?: string | null;
    functionCount?: number;
    secretReturnCount?: number;
    conditionalCount?: number;
}
export interface SummarySink {
    ruleId: RuleId;
    op: string;
    file: string;
    line: number;
}
export interface ParamEffect {
    guarded: boolean;
    sinks: SummarySink[];
    escapes: boolean;
}
export interface ArgParamMapping {
    argIndex?: number;
    calleeArg?: number;
    callerParam: number;
}
export interface FieldReturnEdge {
    retIndex: number;
    field: string;
}
export interface ReturnCallEdge {
    retIndex: number;
    callee: string;
    calleeRetIndex: number;
    callIsMethod: boolean;
    argParamMap: ArgParamMapping[];
}
export interface CallEdge {
    callee: string;
    callIsMethod: boolean;
    argParamMap: ArgParamMapping[];
}
export interface FunctionSummary {
    name: string;
    displayName: string;
    file: string;
    method: boolean;
    params: Array<string | null>;
    secretReturns: Array<Taint | null | undefined>;
    paramToReturn: Array<number[] | undefined>;
    paramEffects: ParamEffect[];
    fieldReturnEdges: FieldReturnEdge[];
    returnEdges: ReturnCallEdge[];
    callEdges: CallEdge[];
}
export interface BaselineEntry {
    file: string;
    ruleId: string;
    message: string;
    count: number;
}
export interface BaselineFile {
    tool: 'wow-secret-lint';
    version: number;
    generated: string;
    patch: string;
    entries: BaselineEntry[];
}
export interface BaselineSummary {
    path: string;
    suppressed: number;
    stale: number;
}
export interface AutofixApplied {
    ruleId: RuleId;
    line: number;
    column: number;
    strategy: string;
    summary: string;
    verified: boolean;
}
export interface AutofixRejected {
    ruleId: RuleId;
    line: number;
    column: number;
    strategy: string;
    reason: string;
    detail: string;
}
export interface AutofixSkipped {
    ruleId: RuleId;
    line: number;
    column: number;
    reason: string;
    message: string;
}
export interface AutofixFileReport {
    file: string;
    changed: boolean;
    written: boolean;
    beforeCount: number;
    afterCount: number;
    applied: AutofixApplied[];
    rejected: AutofixRejected[];
    skipped: AutofixSkipped[];
    diff: string;
}
export interface AutofixSummary {
    dryRun: boolean;
    appliedCount: number;
    rejectedCount: number;
    skippedCount: number;
    filesChanged: number;
    filesWritten: number;
    files: AutofixFileReport[];
}
export interface ProbeMatrixSummaryReport {
    path?: string | null;
    schemaVersion: number;
    snapshotCount: number;
    observedApis: number;
    confirmedSecret: string[];
    promotedSecret: string[];
    downgradedPlain: string[];
}
export interface LintResult {
    version: string;
    target?: string;
    game?: GameMode;
    patch: string;
    flavour: Flavour;
    filesScanned: number;
    findings: Finding[];
    parseErrors: ParseError[];
    warningsBeforeLint: string[];
    snapshot: SnapshotSummary;
    probeMatrix?: ProbeMatrixSummaryReport;
    baseline?: BaselineSummary;
    autofix?: AutofixSummary;
}
export interface ProbeContext {
    instanceType?: string;
    unitToken?: string;
    inCombat?: boolean;
    hasSecretRestrictions?: boolean;
    [key: string]: unknown;
}
export interface ProbeReturnObservation {
    index: number;
    secret?: boolean;
    type?: string;
}
export interface ProbeApiObservation {
    status?: string;
    anySecret?: boolean;
    returns?: ProbeReturnObservation[];
}
export interface ProbeSnapshot {
    context?: ProbeContext;
    apis: Record<string, ProbeApiObservation>;
}
export interface ProbeMatrix {
    schemaVersion: number;
    addon: string;
    snapshots: ProbeSnapshot[];
}
export interface VerifyHarnessContext {
    filePath: string;
    patchedSource: string;
    ast: LuaChunk;
    beforeFindings: Finding[];
    afterFindings: Finding[];
    targetFinding: Finding;
    absolutePath?: string | null;
}
export interface VerifyHarnessResult {
    ok: boolean;
    reason?: string;
}
export type VerifyHarness = (ctx: VerifyHarnessContext) => Promise<VerifyHarnessResult> | VerifyHarnessResult;
export interface EnclosingStatement {
    stmt: LuaStatement;
    clause: LuaIfStatementClause | null;
    inCondition?: boolean;
    inFunction: boolean;
}
export interface CandidateEdit {
    start: number;
    end: number;
    replacement: string;
    strategy: string;
    summary: string;
}
export interface SynthesizerContext {
    stmtInfo: EnclosingStatement;
    source: string;
    finding: Finding;
    guardPaths: string[];
}
export type CustomSynthesizer = (ctx: SynthesizerContext) => CandidateEdit | null;
export interface AnalyzeOptions {
    conditional?: ConditionalMode;
    disable?: Iterable<string>;
    secretGuards?: Iterable<string>;
    accessGuards?: Iterable<string>;
    strict?: boolean;
    patch?: string;
    flavour?: Flavour;
    imports?: Iterable<[string, string]>;
    importedFields?: Iterable<[string, Taint]>;
    runtimeFields?: Iterable<[string, Taint]>;
    importedFns?: Map<string, FunctionSummary>;
    summaryOnly?: boolean;
}
export interface LintOptions {
    game?: GameMode;
    patch?: string;
    conditional?: ConditionalMode;
    disable?: string[];
    secretGuards?: string[];
    accessGuards?: string[];
    strict?: boolean;
    snapshotPath?: string;
    probeMatrix?: ProbeMatrix | Record<string, unknown>;
    probeMatrixPath?: string;
    cwd?: string;
}
export interface AutofixOptions extends LintOptions {
    dryRun?: boolean;
    simPath?: string;
    verifyHarness?: VerifyHarness | null;
    synthesizer?: CustomSynthesizer | null;
}
