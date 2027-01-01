import type { ApiStructureEntry, PatchVersion, RuleId, Severity, TaintCategory } from './types.js';
export declare const PATCHES: readonly PatchVersion[];
export declare const DEFAULT_PATCH: PatchVersion;
/** "12.0, 12.1, 12.1.5 or 12.1.7", for error messages and help text. */
export declare function patchList(patches?: readonly string[]): string;
/**
 * The lowest retail Interface number each surface applies from: 12.1.7 stamps .toc files
 * 120107, 12.1.5 stamps 120105, 12.1.0 stamps 120100, and everything below that is 12.0.
 */
export declare const PATCH_INTERFACES: ReadonlyArray<readonly [PatchVersion, number]>;
/** The patch surface an addon's declared Interface number asks for. */
export declare function patchForInterface(id: number): PatchVersion;
/** True when the selected patch surface is at or after `floor`. */
export declare function patchAtLeast(patch: string | null | undefined, floor: string): boolean;
export interface RuleDefinition {
    severity: Severity;
    patch?: PatchVersion;
    summary: string;
    source: string;
}
export declare const RULES: Record<RuleId, RuleDefinition>;
export declare const RULE_IDS: RuleId[];
/** Widget scripts removed with the Midnight tooltip rewrite. */
export declare const REMOVED_SCRIPTS: Set<string>;
export interface GuardShape {
    safeWhen: boolean;
    prefix: boolean;
}
/** Guard predicates: name -> which branch clears the taint, and whether it clears a whole table. */
export declare const GUARDS: Record<string, GuardShape>;
/** Frame/widget guard methods, called as obj:Method(). They clear the receiver and its fields. */
export declare const GUARD_METHODS: Record<string, {
    safeWhen: boolean;
}>;
/** Recognise built-in guards and common addon guard wrappers by name. */
export declare function guardByName(name: string): GuardShape | null;
/** Calls that launder a secret into something safe to use. */
export declare const SCRUBBERS: Set<string>;
/** Calls the wiki explicitly blesses for secrets, or that live play proved safe. */
export declare const ALLOWED_SINKS: Set<string>;
/** Factory calls returning curve objects whose methods check SecretArguments. */
export declare const CURVE_FACTORIES: Record<string, string>;
/**
 * Fallback SecretArguments for curve methods on pre-refresh snapshots where
 * api.widgets omits secretArguments and flat api.functions keys collide across systems.
 */
export declare const CURVE_METHOD_SECRET_ARGUMENTS: Record<string, Record<string, string>>;
export declare const COMBAT_LOG_EVENTS: Set<string>;
export declare const COMBAT_LOG_REPLACEMENT = "use COMBAT_LOG_EVENT_INTERNAL_UNFILTERED or the C_CombatLog namespace instead";
export declare const AURA_SECRET_APIS: Set<string>;
export declare const IDENTITY_SECRET_APIS: Set<string>;
export declare const AURA_ERRORING_CALLS: Set<string>;
export declare const SELF_EXEMPT_TOKENS: Set<string>;
export declare const AURA_STATE_IDENTITY_APIS: Set<string>;
export declare const CATEGORY_RULES: Record<TaintCategory, RuleId>;
export declare const ITERATORS: Set<string>;
export declare const AURA_SUGGESTION = "show auras with an AuraContainer (AddAuraGroup/AddAuraSlot) instead";
export interface RemovedCallSpec {
    ruleId: RuleId;
    message: string;
}
export declare const REMOVED_CALLS: Record<string, RemovedCallSpec>;
export declare const REMOVED_TEMPLATE = "SecureAuraHeaderTemplate";
export declare const REMOVED_TEMPLATE_MESSAGE = "SecureAuraHeaderTemplate was removed from Mainline in 12.1; migrate to an AuraContainer (AddAuraGroup/AddAuraSlot)";
export declare const RENAMED_STRUCT_FIELDS: Record<string, string>;
export declare const ASPECT_FRAME_TYPES: Set<string>;
export declare const AURA_GROUP_METHODS: Set<string>;
export interface ForbiddenAspectInfo {
    aspect: string;
    verb: string;
}
export declare const FORBIDDEN_ASPECT_METHODS: Record<string, Record<string, ForbiddenAspectInfo>>;
export interface NewAspectRule {
    ruleId: RuleId;
    verb: string;
    argVerb?: string;
}
export declare const NEW_ASPECT_RULES: Record<string, NewAspectRule>;
export declare const ANIMATION_SYSTEMS: Record<string, string>;
export declare const PANDEMIC_KINDS: Set<string>;
export declare const PANDEMIC_ANIMATION_METHODS: Set<string>;
export declare const ANIMATION_FACTORIES: Record<string, string>;
export declare const COOLDOWN_SYSTEM = "FrameAPICooldown";
export declare function isProtectedTemplate(name: string): boolean;
export declare const PROTECTED_BUTTON_GLOBAL: RegExp;
export declare const PROTECTED_COOLDOWN_GLOBAL: RegExp;
export declare const COOLDOWN_FIELDS: Set<string>;
export declare const TRANSLITERATOR_PRECONDITION = "TransliteratorAllowed";
/**
 * 'Null' or 'Remove' when an ICU transliterator ID runs one of them, else null.
 */
export declare function refusedTransliterator(id: string): 'Null' | 'Remove' | null;
export declare const COOLDOWN_SUGGESTION = "drive your own Cooldown frame instead, or leave the protected one to Blizzard";
export declare const HOOK_SUGGESTION = "return early when self:IsProtected(), or call it on a Cooldown frame of your own";
export declare const C_INTL_1217_SECRET_ALLOWED: Set<string>;
export declare const C_INTL_1217_ALLOWED_LIST: string;
export declare function isPlayerOnlyUnitToken(token: unknown): boolean;
export declare const GUID_SPLIT_CALLS: Set<string>;
export declare const GUID_MATCH_CALLS: Set<string>;
export declare const GUID_OBFUSCATED_FIELDS: Set<number>;
/**
 * True when a Lua pattern passed to string.match/guid:match captures realm/server/spawn fields
 * across '-' separators (field #2..#4 or #7, or multiple '-' captures not discarded to '_').
 */
export declare function guidMatchCapturesRealm(pattern: string, targetNames?: string[] | null): boolean;
/**
 * Decide how a boolean test on a secret should be reported.
 * Returns 'error' when the documented type is bool, null when it is a documented non-bool,
 * and 'warning' when the type is unknown.
 */
export declare function booleanTestSeverity(type: string | null | undefined, structures?: Record<string, ApiStructureEntry>): Severity | null;
