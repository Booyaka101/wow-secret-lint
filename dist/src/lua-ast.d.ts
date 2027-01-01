export interface LuaPosition {
    line: number;
    column: number;
}
export interface LuaLocation {
    start: LuaPosition;
    end: LuaPosition;
}
export type LuaRange = [number, number];
export interface LuaNodeBase {
    type: string;
    loc?: LuaLocation;
    range?: LuaRange;
}
export interface LuaIdentifier extends LuaNodeBase {
    type: 'Identifier';
    name: string;
}
export interface LuaStringLiteral extends LuaNodeBase {
    type: 'StringLiteral';
    value: string | null;
    raw: string;
}
export interface LuaNumericLiteral extends LuaNodeBase {
    type: 'NumericLiteral';
    value: number;
    raw: string;
}
export interface LuaBooleanLiteral extends LuaNodeBase {
    type: 'BooleanLiteral';
    value: boolean;
    raw: string;
}
export interface LuaNilLiteral extends LuaNodeBase {
    type: 'NilLiteral';
    value: null;
    raw: string;
}
export interface LuaVarargLiteral extends LuaNodeBase {
    type: 'VarargLiteral';
    value: string;
    raw: string;
}
export interface LuaMemberExpression extends LuaNodeBase {
    type: 'MemberExpression';
    indexer: '.' | ':';
    identifier: LuaIdentifier;
    base: LuaExpression;
}
export interface LuaIndexExpression extends LuaNodeBase {
    type: 'IndexExpression';
    base: LuaExpression;
    index: LuaExpression;
}
export interface LuaUnaryExpression extends LuaNodeBase {
    type: 'UnaryExpression';
    operator: string;
    argument: LuaExpression;
}
export interface LuaBinaryExpression extends LuaNodeBase {
    type: 'BinaryExpression';
    operator: string;
    left: LuaExpression;
    right: LuaExpression;
}
export interface LuaLogicalExpression extends LuaNodeBase {
    type: 'LogicalExpression';
    operator: 'and' | 'or';
    left: LuaExpression;
    right: LuaExpression;
}
export interface LuaTableKey extends LuaNodeBase {
    type: 'TableKey';
    key: LuaExpression;
    value: LuaExpression;
}
export interface LuaTableKeyString extends LuaNodeBase {
    type: 'TableKeyString';
    key: LuaIdentifier;
    value: LuaExpression;
}
export interface LuaTableValue extends LuaNodeBase {
    type: 'TableValue';
    value: LuaExpression;
}
export type LuaTableField = LuaTableKey | LuaTableKeyString | LuaTableValue;
export interface LuaTableConstructorExpression extends LuaNodeBase {
    type: 'TableConstructorExpression';
    fields: LuaTableField[];
}
export interface LuaCallExpression extends LuaNodeBase {
    type: 'CallExpression';
    base: LuaExpression;
    arguments: LuaExpression[];
}
export interface LuaStringCallExpression extends LuaNodeBase {
    type: 'StringCallExpression';
    base: LuaExpression;
    argument: LuaStringLiteral;
}
export interface LuaTableCallExpression extends LuaNodeBase {
    type: 'TableCallExpression';
    base: LuaExpression;
    argument: LuaTableConstructorExpression;
}
export type LuaAnyCallExpression = LuaCallExpression | LuaStringCallExpression | LuaTableCallExpression;
export interface LuaFunctionDeclaration extends LuaNodeBase {
    type: 'FunctionDeclaration';
    identifier: LuaIdentifier | LuaMemberExpression | null;
    isLocal: boolean;
    parameters: Array<LuaIdentifier | LuaVarargLiteral>;
    body: LuaStatement[];
}
export interface LuaLocalStatement extends LuaNodeBase {
    type: 'LocalStatement';
    variables: LuaIdentifier[];
    init: LuaExpression[];
}
export interface LuaAssignmentStatement extends LuaNodeBase {
    type: 'AssignmentStatement';
    variables: Array<LuaIdentifier | LuaMemberExpression | LuaIndexExpression>;
    init: LuaExpression[];
}
export interface LuaCallStatement extends LuaNodeBase {
    type: 'CallStatement';
    expression: LuaAnyCallExpression;
}
export interface LuaIfClause extends LuaNodeBase {
    type: 'IfClause' | 'ElseIfClause';
    condition: LuaExpression;
    body: LuaStatement[];
}
export interface LuaElseClause extends LuaNodeBase {
    type: 'ElseClause';
    condition?: undefined;
    body: LuaStatement[];
}
export type LuaIfStatementClause = LuaIfClause | LuaElseClause;
export interface LuaIfStatement extends LuaNodeBase {
    type: 'IfStatement';
    clauses: LuaIfStatementClause[];
}
export interface LuaWhileStatement extends LuaNodeBase {
    type: 'WhileStatement';
    condition: LuaExpression;
    body: LuaStatement[];
}
export interface LuaRepeatStatement extends LuaNodeBase {
    type: 'RepeatStatement';
    condition: LuaExpression;
    body: LuaStatement[];
}
export interface LuaDoStatement extends LuaNodeBase {
    type: 'DoStatement';
    body: LuaStatement[];
}
export interface LuaReturnStatement extends LuaNodeBase {
    type: 'ReturnStatement';
    arguments: LuaExpression[];
}
export interface LuaForNumericStatement extends LuaNodeBase {
    type: 'ForNumericStatement';
    variable: LuaIdentifier;
    start: LuaExpression;
    end: LuaExpression;
    step: LuaExpression | null;
    body: LuaStatement[];
}
export interface LuaForGenericStatement extends LuaNodeBase {
    type: 'ForGenericStatement';
    variables: LuaIdentifier[];
    iterators: LuaExpression[];
    body: LuaStatement[];
}
export interface LuaBreakStatement extends LuaNodeBase {
    type: 'BreakStatement';
}
export interface LuaLabelStatement extends LuaNodeBase {
    type: 'LabelStatement';
    label: LuaIdentifier;
}
export interface LuaGotoStatement extends LuaNodeBase {
    type: 'GotoStatement';
    label: LuaIdentifier;
}
export interface LuaChunk extends LuaNodeBase {
    type: 'Chunk';
    body: LuaStatement[];
}
export type LuaExpression = LuaIdentifier | LuaStringLiteral | LuaNumericLiteral | LuaBooleanLiteral | LuaNilLiteral | LuaVarargLiteral | LuaMemberExpression | LuaIndexExpression | LuaUnaryExpression | LuaBinaryExpression | LuaLogicalExpression | LuaTableConstructorExpression | LuaCallExpression | LuaStringCallExpression | LuaTableCallExpression | LuaFunctionDeclaration;
export type LuaStatement = LuaLocalStatement | LuaAssignmentStatement | LuaCallStatement | LuaIfStatement | LuaWhileStatement | LuaRepeatStatement | LuaDoStatement | LuaReturnStatement | LuaForNumericStatement | LuaForGenericStatement | LuaFunctionDeclaration | LuaBreakStatement | LuaLabelStatement | LuaGotoStatement;
export type LuaNode = LuaChunk | LuaStatement | LuaExpression | LuaIfStatementClause | LuaTableField;
export interface LuaParseOptions {
    locations?: boolean;
    ranges?: boolean;
    comments?: boolean;
    scope?: boolean;
    luaVersion?: '5.1' | '5.2' | '5.3' | 'LuaJIT';
}
export interface LuaParserModule {
    parse(code: string, options?: LuaParseOptions): LuaChunk;
}
