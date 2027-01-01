import type { LuaChunk } from './lua-ast.js';
import type { AnalyzeOptions, ApiSnapshot, Finding, FunctionSummary, ParseError, Taint } from './types.js';
/** Check .xml markup for templates 12.1 removed. */
export declare function analyzeXml(source: string, filePath: string, options?: AnalyzeOptions): Finding[];
export interface ParseLuaResult {
    ast: LuaChunk | null;
    parseError: ParseError | null;
}
/** Parse Lua source once (Lua 5.1 with 5.2 fallback for semicolon-after-break). */
export declare function parseLua(source: string, filePath?: string, { ranges }?: {
    ranges?: boolean;
}): ParseLuaResult;
export interface AnalyzeAstResult {
    findings: Finding[];
    exports: Array<[string, string]>;
    fieldExports: Array<[string, Taint]>;
    runtimeFieldExports: Array<[string, Taint]>;
    fnExports: Array<[string, FunctionSummary]>;
    parseError: null;
}
/** Analyse a pre-parsed Lua AST with optional cross-file imports and summary extraction. */
export declare function analyzeAst(ast: LuaChunk, filePath: string, api: ApiSnapshot, options?: AnalyzeOptions): AnalyzeAstResult;
export interface AnalyzeSourceResult {
    findings: Finding[];
    exports: Array<[string, string]>;
    parseError: ParseError | null;
}
/** Analyse one Lua source file. */
export declare function analyzeSource(source: string, filePath: string, api: ApiSnapshot, options?: AnalyzeOptions): AnalyzeSourceResult;
