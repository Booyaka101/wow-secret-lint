// The rule table. Every entry maps 1:1 to a sentence Blizzard actually publishes.
// `source` records where the rule comes from so nothing here is folklore.

import { mainlineInterface } from './toc.mjs';

const WIKI = 'https://warcraft.wiki.gg/wiki/Secret_Values';
const PATCH = 'https://warcraft.wiki.gg/wiki/Patch_12.0.0/API_changes';
const PATCH121 = 'https://warcraft.wiki.gg/wiki/Patch_12.1.0/API_changes';
const PATCH1215 = 'https://warcraft.wiki.gg/wiki/Patch_12.1.5/API_changes';
const PATCH1217 = 'https://warcraft.wiki.gg/wiki/Patch_12.1.7/API_changes';

export const PATCHES = ['12.0', '12.1', '12.1.5', '12.1.7'];
export const DEFAULT_PATCH = '12.1.7';

/** "12.0, 12.1, 12.1.5 or 12.1.7", for error messages and help text. */
export function patchList(patches = PATCHES) {
  return patches.length < 2 ? patches.join('') : `${patches.slice(0, -1).join(', ')} or ${patches.at(-1)}`;
}

/**
 * The lowest retail Interface number each surface applies from: 12.1.7 stamps .toc files
 * 120107, 12.1.5 stamps 120105, 12.1.0 stamps 120100, and everything below that is 12.0.
 */
export const PATCH_INTERFACES = [
  ['12.1.7', 120107],
  ['12.1.5', 120105],
  ['12.1', 120100],
  ['12.0', 0],
];

/** The patch surface an addon's declared Interface number asks for. */
export function patchForInterface(id) {
  const match = PATCH_INTERFACES.find(([, floor]) => mainlineInterface(id) >= floor);
  return match ? match[0] : DEFAULT_PATCH;
}

/** True when the selected patch surface is at or after `floor`. */
export function patchAtLeast(patch, floor) {
  const a = String(patch ?? DEFAULT_PATCH).split('.').map(Number);
  const b = String(floor).split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d > 0;
  }
  return true;
}

export const RULES = {
  WSL001: {
    severity: 'error',
    summary: 'arithmetic on a secret value',
    source: `${WIKI} : "Tainted code is not allowed to perform arithmetic on secret values."`,
  },
  WSL002: {
    severity: 'error',
    summary: 'comparison of a secret value',
    source: `${WIKI} : "Tainted code is not allowed to compare or perform boolean tests on secret values."`,
  },
  WSL003: {
    severity: 'error',
    summary: 'call of a secret value as-if it were a function',
    source: `${WIKI} : "Tainted code is not allowed to call secret values as-if they were functions."`,
  },
  WSL004: {
    severity: 'error',
    summary: 'length operator (#) on a secret value',
    source: `${WIKI} : "Tainted code is not allowed to use the length operator (#) on secret values."`,
  },
  WSL005: {
    severity: 'error',
    summary: 'indexed access, indexed assignment, or table key using a secret value',
    source: `${WIKI} : "Tainted code is not allowed to perform indexed access or assignment (secret["foo"] = 1) on secret values." / "...to store secret values as keys in tables."`,
  },
  WSL006: {
    severity: 'error',
    summary: 'secret value passed to an API whose SecretArguments does not allow it',
    source: 'Blizzard_APIDocumentationGenerated: SecretArguments = "NotAllowed" / "AllowedWhenUntainted"',
  },
  WSL007: {
    severity: 'error',
    summary: 'boolean test on a secret value',
    source: `${WIKI} : "Tainted code is not allowed to compare or perform boolean tests on secret values." Not reported when the documented return type is a non-boolean, because the same page states "Tainted code is allowed to perform boolean tests on non-boolean type secrets."`,
  },
  WSL008: {
    severity: 'error',
    summary: 'registering COMBAT_LOG_EVENT or COMBAT_LOG_EVENT_UNFILTERED',
    source: `${PATCH} : "COMBAT_LOG_EVENT and COMBAT_LOG_EVENT_UNFILTERED will error when trying to register them."`,
  },
  WSL009: {
    severity: 'warning',
    summary: 'secret value crosses a function boundary with no guard',
    source: 'Inferred. The callee never calls issecretvalue/canaccessvalue on the parameter, so any forbidden operation added there later errors at runtime.',
  },
  WSL010: {
    severity: 'warning',
    summary: 'conditionally secret value used with no guard anywhere in scope',
    source: 'Blizzard_APIDocumentationGenerated: SecretWhen*/SecretIn*/SecretReturnsForAspect. The value is secret only while that restriction is active, so this is a warning rather than an error.',
  },
  WSL012: {
    severity: 'error',
    patch: '12.1',
    summary: 'forbidden operation on a secret aura vector',
    source: `${PATCH121} : "when auras are secret (during combat, encounters, M+, and PvP matches), all of the UnitAura APIs will now either return full secrets or nil when called by addons. That means that APIs like GetUnitAuras and GetUnitAuraInstanceIDs will return a secret vector, meaning addon code will not be able to determine how many auras it contains or iterate through it for display."`,
  },
  WSL013: {
    severity: 'error',
    patch: '12.1',
    summary: 'forbidden operation on a secret unit identity value',
    source: `${PATCH121} : "A number of Unit APIs have been changed to return secret values when the unit's identity is secret", naming UnitClass, UnitClassBase, UnitRace, UnitSex and UnitSexBase; "UnitIsCharmed and UnitIsPossessed APIs now return secret values when auras are secret."`,
  },
  WSL014: {
    severity: 'error',
    patch: '12.1',
    summary: 'symbol removed or renamed in 12.1',
    source: `${PATCH121} : "UIParentLoadAddOn has been renamed to LoadAddOnWithErrorHandling." / "CanAccessObject has been replaced with FrameScriptObject:CanBeAccessedInContext." / "SecureAuraHeaderTemplate has been removed from Mainline"; C_UnitAuras.TriggerPrivateAuraShowDispelType is in the Removed list.`,
  },
  WSL015: {
    severity: 'warning',
    patch: '12.1',
    summary: 'deprecated getglobal/setglobal',
    source: `${PATCH121} : "Deprecated getglobal and setglobal."`,
  },
  WSL016: {
    severity: 'warning',
    patch: '12.1',
    summary: 'showCountdownFrame passed to a private-aura API',
    source: `${PATCH121} : showCountdownFrame was removed from AddPrivateAuraAnchorArgs and UnitPrivateAuraAnchorInfo, replaced by showCooldownFrame, showCooldownEdge and showDispelIcon. The field is silently ignored, so the cooldown swipe stops appearing with no Lua error. Note that AuraContainers now source private auras (AuraContainerPrivateAuraSource), which is the migration rather than the rename.`,
  },
  WSL017: {
    severity: 'error',
    patch: '12.1',
    summary: 'forbidden-aspect operation on an AuraButton or AuraContainer',
    source: `${PATCH121} : "Aura Buttons have had the following Forbidden Aspects applied to them: UntrustedScriptExecution, UntrustedLayoutScriptExecution, AlwaysPropagateInput, ScriptedInput, and QueryFocus" / "Aura Containers have had the EventRegistrations Forbidden Aspect applied to them."`,
  },
  WSL018: {
    severity: 'error',
    patch: '12.1',
    summary: 'call of an aura API that errors while auras are secret',
    source: `${PATCH121} : "C_UnitAura and C_TooltipInfo APIs that provide access to aura data via index, slot, or instance ID will Lua error when called by addons while auras are secret."`,
  },
  WSL019: {
    severity: 'error',
    patch: '12.1.5',
    summary: 'querying the progress or state of an animation carrying the QueryAnimationProgress aspect',
    source: `${PATCH1215} : new forbidden aspect "QueryAnimationProgress: prevents querying the progress of an animation or whether it is running." Blizzard_APIDocumentationGenerated names the methods that check it with ChecksForbiddenAspects, and Enum.ForbiddenAspect documents it as "Restricts APIs that query the progress or state of animations."`,
  },
  WSL020: {
    severity: 'error',
    patch: '12.1.5',
    summary: 'adding or reparenting an animation on a group carrying the AddAnimations aspect',
    source: `${PATCH1215} : new forbidden aspect "AddAnimations: prevents animations from being added or reparented." Enum.ForbiddenAspect documents it as "Restricts APIs that add animations to animation groups."`,
  },
  WSL021: {
    severity: 'error',
    patch: '12.1.5',
    summary: 'SetCooldown or Clear called on a protected cooldown frame',
    source: `${PATCH1215} : "The SetCooldown and Clear cooldown APIs can no longer be called from tainted code when the cooldown frame itself is protected." Blizzard_APIDocumentationGenerated marks the six FrameAPICooldown methods IsProtectedFunction = true in 12.1.5 and marked none of them in 12.1.`,
  },
  WSL022: {
    severity: 'warning',
    patch: '12.1.5',
    summary: 'secret text passed to C_Intl.Transliterate with a Null or Remove transliterator',
    source: `Blizzard_APIDocumentationGenerated (12.1.5 build 69952): C_Intl.Transliterate carries the TransliteratorAllowed precondition, "Prevents Remove and Null transliterators when used with secret text arguments.", FailureMode = "ReturnNothing". The call returns nothing rather than erroring, so this is a warning. ${PATCH1215} : C_Intl.Transliterate "does not allow Null or Remove transliterators for secret text from tainted code."`,
  },
  WSL023: {
    severity: 'error',
    patch: '12.0',
    summary: 'HookScript/SetScript for a widget script removed with the Midnight tooltip rewrite',
    source:
      'Live crash on the Forever client (Midnight): GameTooltip:HookScript("OnTooltipSetUnit", ...) errors because the 12.0 tooltip rewrite removed the OnTooltipSet* script family, deprecated since 10.0.2 in favour of TooltipDataProcessor/TooltipDataManager. WhyHidden v0.3.3 proves the guard: HasScript returns false for the missing script, so the hook is skipped at runtime. Flagged only when the call is not inside a matching HasScript guard.',
  },
  WSL024: {
    severity: 'warning',
    patch: '12.1.7',
    summary: 'parsing a realm or server ID from a creature, vehicle, pet, or gameobject GUID returns obfuscated values in 12.1.7+',
    source: `${PATCH1217} : "The server ID and spawn ID portions of cast, creature, vehicle, pet, and game object GUIDs have been replaced with obfuscated values."`,
  },
};

export const RULE_IDS = Object.keys(RULES);

/**
 * Widget scripts no widget has since the Midnight tooltip rewrite. OnTooltipSetUnit is
 * confirmed by a live error on the Forever client; the rest are the same family, all
 * deprecated together in 10.0.2. OnTooltipCleared is deliberately absent: nothing shows
 * it was removed, and the conservative list keeps the error-severity rule honest.
 */
export const REMOVED_SCRIPTS = new Set([
  'OnTooltipSetUnit',
  'OnTooltipSetItem',
  'OnTooltipSetSpell',
  'OnTooltipSetEquipmentSet',
]);

/** Guard predicates: name -> which branch clears the taint, and whether it clears a whole table. */
export const GUARDS = {
  issecretvalue: { safeWhen: false, prefix: false },
  canaccessvalue: { safeWhen: true, prefix: false },
  issecrettable: { safeWhen: false, prefix: true },
  canaccesstable: { safeWhen: true, prefix: true },
  hasanysecretvalues: { safeWhen: false, prefix: true },
};

/** Frame/widget guard methods, called as obj:Method(). They clear the receiver and its fields. */
export const GUARD_METHODS = {
  HasSecretValues: { safeWhen: false },
  HasSecretAspect: { safeWhen: false },
  HasAnySecretAspect: { safeWhen: false },
};

/**
 * Addons almost always wrap the raw guards (KkthnxUI ships `IsSecret`, BigWigs ships
 * `self:IsSecret`). v1 does no cross-file analysis, so recognise the wrappers by name.
 * Returns the guard shape, or null when the name is not a guard.
 */
export function guardByName(name) {
  const bare = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : name;
  if (Object.prototype.hasOwnProperty.call(GUARDS, bare)) return GUARDS[bare];
  if (Object.prototype.hasOwnProperty.call(GUARD_METHODS, bare)) {
    return { safeWhen: GUARD_METHODS[bare].safeWhen, prefix: true };
  }
  if (/^(is|has|hasany)_?secret/i.test(bare)) return { safeWhen: false, prefix: false };
  if (/^can_?access/i.test(bare)) return { safeWhen: true, prefix: false };
  return null;
}

/** Calls that launder a secret into something safe to use. */
export const SCRUBBERS = new Set(['scrubsecretvalues', 'secretwrap']);

/**
 * Calls the wiki explicitly blesses for secrets, or that live play proved safe. Their
 * results are not tracked as secret. tostring is deliberately absent: it passes the
 * secret marker through to its result (a compare on tostring(secret) errors in the
 * live client), so it propagates taint instead of scrubbing it.
 */
export const ALLOWED_SINKS = new Set([
  'string.concat',
  'string.format',
  'string.join',
  'format',
  'strjoin',
  'strconcat',
  'strformat',
  'SetText',
]);

export const COMBAT_LOG_EVENTS = new Set(['COMBAT_LOG_EVENT', 'COMBAT_LOG_EVENT_UNFILTERED']);

export const COMBAT_LOG_REPLACEMENT =
  'use COMBAT_LOG_EVENT_INTERNAL_UNFILTERED or the C_CombatLog namespace instead';

/** Documented Lua types that can never be a boolean, so a boolean test on them is allowed. */
const NON_BOOL_TYPES = new Set([
  'number',
  'string',
  'cstring',
  'kstring',
  'luaIndex',
  'time_t',
  'fileID',
  'WOWGUID',
  'BigUInteger',
  'BigInteger',
  'uiUnit',
  'colorRGB',
  'colorRGBA',
  'textureAtlas',
  'textureKit',
]);

// ------------------------------------------------------------- patch 12.1 surface
//
// None of this is in Blizzard's generated documentation. Aura secrecy is behavioural
// ("when auras are secret ... return full secrets or nil"), documented only in the 12.1
// patch notes, so the snapshot cannot carry it and these lists seed the taint instead.

/**
 * APIs whose returns are a secret aura vector or secret aura data in 12.1. Taints they
 * produce carry category 'aura' and report as WSL012. Bare names are listed too because
 * the snapshot registers global aliases for namespaced functions.
 */
export const AURA_SECRET_APIS = new Set(
  [
    'C_UnitAuras.GetUnitAuras',
    'C_UnitAuras.GetUnitAuraInstanceIDs',
    'C_UnitAuras.GetAuraSlots',
    'C_UnitAuras.GetAuraDataByIndex',
    'C_UnitAuras.GetAuraDataBySlot',
    'C_UnitAuras.GetAuraDataByAuraInstanceID',
    'C_UnitAuras.GetBuffDataByIndex',
    'C_UnitAuras.GetDebuffDataByIndex',
    // "all of the UnitAura APIs" per the 12.1 notes, so the by-spell lookups too.
    'C_UnitAuras.GetAuraDataBySpellName',
    'C_UnitAuras.GetUnitAuraBySpellID',
    'C_UnitAuras.GetPlayerAuraBySpellID',
    'C_UnitAuras.GetCooldownAuraBySpellID',
  ].flatMap((n) => [n, n.slice(n.indexOf('.') + 1)])
);

/**
 * Unit APIs the 12.1 notes name as returning secrets. Category 'identity', rule WSL013.
 * This is the notes' full list, every one of which also carries
 * SecretWhenUnitIdentityRestricted in the generated docs. GetInspectSpecialization is in
 * that list too but the global was removed in the same patch, so it lives in REMOVED_CALLS.
 */
export const IDENTITY_SECRET_APIS = new Set([
  'UnitClass',
  'UnitClassBase',
  'UnitRace',
  'UnitSex',
  'UnitSexBase',
  'UnitIsCharmed',
  'UnitIsPossessed',
  'UnitIsOwnerOrControllerOfUnit',
  'UnitPhaseReason',
  'UnitGroupRolesAssigned',
  'UnitGroupRolesAssignedEnum',
  'UnitIsRaidOfficer',
  'UnitInRaid',
  'UnitIsPVP',
  'UnitIsGroupLeader',
  'UnitIsGroupAssistant',
  'UnitLeadsAnyGroup',
  'UnitGetAvailableRoles',
]);

/**
 * Aura APIs reached by index, slot or instance id. The 12.1 notes say the call itself
 * errors while auras are secret, so the call site is reported (WSL018) on top of any
 * misuse of what it returns.
 */
export const AURA_ERRORING_CALLS = new Set(
  [
    'C_UnitAuras.GetAuraDataByIndex',
    'C_UnitAuras.GetAuraDataBySlot',
    'C_UnitAuras.GetAuraDataByAuraInstanceID',
    'C_UnitAuras.GetBuffDataByIndex',
    'C_UnitAuras.GetDebuffDataByIndex',
    'C_UnitAuras.GetAuraSlots',
    'C_UnitAuras.IsAuraFilteredOutByInstanceID',
    'C_TooltipInfo.GetUnitAura',
    'C_TooltipInfo.GetUnitBuff',
    'C_TooltipInfo.GetUnitDebuff',
    'C_TooltipInfo.GetUnitBuffByAuraInstanceID',
    'C_TooltipInfo.GetUnitDebuffByAuraInstanceID',
  ].flatMap((n) => [n, n.slice(n.indexOf('.') + 1)])
);

/**
 * Literal unit tokens that keep identity APIs non-secret. The 12.1 notes state it for
 * UnitIsCharmed/UnitIsPossessed ("no longer return secret values if the unit token passed
 * is 'player', 'pet', or 'vehicle'"); for the rest only "player" is exempted, because the
 * change exists to stop addons comparing secret units and a unit is never secret to itself.
 */
export const SELF_EXEMPT_TOKENS = new Set(['player', 'pet', 'vehicle']);
export const AURA_STATE_IDENTITY_APIS = new Set(['UnitIsCharmed', 'UnitIsPossessed']);

/** Operator findings on a categorised taint report as the 12.1 rule instead. */
export const CATEGORY_RULES = { aura: 'WSL012', identity: 'WSL013' };

/** Iterating a secret vector cannot work; flagged for categorised taints only. */
export const ITERATORS = new Set(['pairs', 'ipairs', 'next', 'unpack']);

export const AURA_SUGGESTION =
  'show auras with an AuraContainer (AddAuraGroup/AddAuraSlot) instead';

/**
 * Calls removed, renamed or deprecated in 12.1. The removals are the 19 entries of the
 * Removed column of the patch's global function table; the count in that table header is
 * what pins the list. A replacement is named only where the notes state the rename, or
 * where the bare global moved into a namespace under the same name and the target is
 * present in the generated docs. The rest say only that the symbol is gone, because
 * inventing a replacement is worse than admitting there is none.
 */
function removal(name, replacement) {
  return {
    ruleId: 'WSL014',
    message: replacement
      ? `${name}() was removed or renamed in 12.1; use ${replacement}() instead`
      : `${name}() was removed in 12.1 and no replacement is documented; calling it errors on a nil value`,
  };
}

export const REMOVED_CALLS = {
  UIParentLoadAddOn: {
    ruleId: 'WSL014',
    message: 'UIParentLoadAddOn() was renamed in 12.1; call LoadAddOnWithErrorHandling() instead',
  },
  CanAccessObject: {
    ruleId: 'WSL014',
    message: 'CanAccessObject() was removed in 12.1; use FrameScriptObject:CanBeAccessedInContext() instead',
  },
  'C_UnitAuras.TriggerPrivateAuraShowDispelType': {
    ruleId: 'WSL014',
    message:
      'C_UnitAuras.TriggerPrivateAuraShowDispelType() was removed in 12.1; use the showDispelIcon option on private aura anchors instead',
  },

  // Renames the notes state outright.
  'C_UnitAuras.AddPrivateAuraAppliedSound': removal(
    'C_UnitAuras.AddPrivateAuraAppliedSound',
    'C_UnitAuras.AddAuraSound'
  ),
  'C_UnitAuras.RemovePrivateAuraAppliedSound': removal(
    'C_UnitAuras.RemovePrivateAuraAppliedSound',
    'C_UnitAuras.RemoveAuraSound'
  ),

  // Bare globals that moved into a namespace under the same name.
  CanSurrenderArena: removal('CanSurrenderArena', 'C_PvP.CanSurrenderArena'),
  GetInspectSpecialization: removal('GetInspectSpecialization', 'C_SpecializationInfo.GetInspectSpecialization'),
  GetInventorySlotInfo: removal('GetInventorySlotInfo', 'C_PaperDollInfo.GetInventorySlotInfo'),
  'C_SuperTrack.GetNextWaypointForMap': removal(
    'C_SuperTrack.GetNextWaypointForMap',
    'C_Navigation.GetNextWaypointForMap'
  ),

  // Removed with no replacement this project can verify.
  BNGetFriendInviteInfo: removal('BNGetFriendInviteInfo'),
  BNSendVerifiedBattleTagInvite: removal('BNSendVerifiedBattleTagInvite'),
  CancelItemTempEnchantment: removal('CancelItemTempEnchantment'),
  GetWeaponEnchantInfo: removal('GetWeaponEnchantInfo'),
  SetTableSecurityOption: removal('SetTableSecurityOption'),
  'C_DyeColor.GetDyeColorForItem': removal('C_DyeColor.GetDyeColorForItem'),
  'C_DyeColor.GetDyeColorForItemLocation': removal('C_DyeColor.GetDyeColorForItemLocation'),
  'C_Housing.IsInsideOwnHouse': removal('C_Housing.IsInsideOwnHouse'),
  'C_HousingLayout.GetNumFloors': removal('C_HousingLayout.GetNumFloors'),
  'C_Ping.GetContextualPingTypeForUnit': removal('C_Ping.GetContextualPingTypeForUnit'),
  'C_PvP.JoinRandomTrainingGround': removal('C_PvP.JoinRandomTrainingGround'),
  'C_RecruitAFriend.IsEnabled': removal('C_RecruitAFriend.IsEnabled'),

  getglobal: {
    ruleId: 'WSL015',
    message: 'getglobal() is deprecated in 12.1; use _G[name] instead',
  },
  setglobal: {
    ruleId: 'WSL015',
    message: 'setglobal() is deprecated in 12.1; use _G[name] = value instead',
  },
};

export const REMOVED_TEMPLATE = 'SecureAuraHeaderTemplate';
export const REMOVED_TEMPLATE_MESSAGE =
  'SecureAuraHeaderTemplate was removed from Mainline in 12.1; migrate to an AuraContainer (AddAuraGroup/AddAuraSlot)';

/** Structure fields renamed in 12.1 whose old name is silently ignored at runtime. */
export const RENAMED_STRUCT_FIELDS = {
  showCountdownFrame: 'showCooldownFrame',
};

/** CreateFrame frame types that carry Forbidden Aspects from creation. */
export const ASPECT_FRAME_TYPES = new Set(['AuraContainer', 'AuraButton']);

/** Container methods whose options table hands AuraButtons to an initializeFrame callback. */
export const AURA_GROUP_METHODS = new Set(['AddAuraGroup', 'AddAuraSlot', 'AddItemEnchantment']);

/**
 * Methods disallowed by the Forbidden Aspects each frame type carries. Buttons additionally
 * get event registration flagged: they join the container's forbidden partition and the 12.1
 * announcement says addons cannot "register events on those buttons".
 */
const BUTTON_SCRIPTS = { aspect: 'UntrustedScriptExecution', verb: 'installing a script handler' };
const EVENT_REG = { aspect: 'EventRegistrations', verb: 'registering for events' };
const INPUT_CALL = { aspect: 'ScriptedInput', verb: 'calling an input API' };
const FOCUS_QUERY = { aspect: 'QueryFocus', verb: 'querying focus' };

export const FORBIDDEN_ASPECT_METHODS = {
  AuraButton: {
    SetScript: BUTTON_SCRIPTS,
    HookScript: BUTTON_SCRIPTS,
    RegisterEvent: EVENT_REG,
    RegisterUnitEvent: EVENT_REG,
    RegisterAllEvents: EVENT_REG,
    Click: INPUT_CALL,
    SetFocus: INPUT_CALL,
    EnableMouse: INPUT_CALL,
    EnableKeyboard: INPUT_CALL,
    EnableMouseWheel: INPUT_CALL,
    EnableGamePadButton: INPUT_CALL,
    EnableGamePadStick: INPUT_CALL,
    SetPropagateKeyboardInput: INPUT_CALL,
    SetPassThroughButtons: INPUT_CALL,
    RegisterForClicks: INPUT_CALL,
    RegisterForDrag: INPUT_CALL,
    IsMouseOver: FOCUS_QUERY,
    IsMouseMotionFocus: FOCUS_QUERY,
    HasFocus: FOCUS_QUERY,
  },
  AuraContainer: {
    RegisterEvent: EVENT_REG,
    RegisterUnitEvent: EVENT_REG,
    RegisterAllEvents: EVENT_REG,
  },
};

// ----------------------------------------------------------- patch 12.1.5 surface
//
// Unlike the 12.1 aura rules, this surface is in Blizzard's generated documentation: every
// method that checks a forbidden aspect carries ChecksForbiddenAspects, and the six cooldown
// methods gained IsProtectedFunction. The snapshot's `widgets` map holds both, so nothing
// below lists methods; it only says which object a tracked local is, and which objects carry
// the new aspects.

/** The two forbidden aspects 12.1.5 added, and how each one reports. */
export const NEW_ASPECT_RULES = {
  QueryAnimationProgress: { ruleId: 'WSL019', verb: 'querying the progress or running state of' },
  AddAnimations: {
    ruleId: 'WSL020',
    verb: 'adding an animation to',
    argVerb: 'reparenting an animation onto',
  },
};

/** Animation object kinds the analyser tracks, mapped to their documented system name. */
export const ANIMATION_SYSTEMS = {
  Animation: 'SimpleAnimAPI',
  AnimationGroup: 'SimpleAnimGroupAPI',
  PandemicAnimation: 'SimpleAnimAPI',
  PandemicAnimationGroup: 'SimpleAnimGroupAPI',
};

/**
 * The kinds that carry the new aspects. An animation group is plain until it is handed to a
 * Pandemic trigger: the 12.1.5 notes say "Animations used by Pandemic triggers also gain the
 * existing ChangeAnimationTarget forbidden aspect", and Blizzard's own sample builds the group
 * and its animations first, then registers it. Flagging the build would flag that sample.
 */
export const PANDEMIC_KINDS = new Set(['PandemicAnimation', 'PandemicAnimationGroup']);

/** AuraButton methods that register an animation group with a Pandemic trigger. */
export const PANDEMIC_ANIMATION_METHODS = new Set([
  'AddPandemicEnterAnimation',
  'AddPandemicActiveAnimation',
  'AddPandemicLeaveAnimation',
]);

/** Methods that hand back a new animation object, and the kind they produce. */
export const ANIMATION_FACTORIES = { CreateAnimationGroup: 'AnimationGroup', CreateAnimation: 'Animation' };

export const COOLDOWN_SYSTEM = 'FrameAPICooldown';

/**
 * A frame is protected when it "was explicitly specified as protected at the time of
 * creation" (ScriptRegion:IsProtected), which for an addon means a secure template:
 * "protection is generally inherited from specially designed templates such as
 * SecureTemplates" (Secure Execution and Tainting).
 *
 * Protection does not run the other way down the frame tree. Parenting a protected frame to
 * another frame protects the *parent*, implicitly and recursively, so a Cooldown an addon
 * creates under a secure button is not itself protected and is not this rule's business.
 */
export function isProtectedTemplate(name) {
  return name.startsWith('Secure');
}

/**
 * Blizzard's action buttons, which "form the basis of the Blizzard action and spell buttons"
 * that the protected-frame concept exists for. The names come from
 * Blizzard_ActionBar/Shared/ActionBar.lua, which names each button "ActionButton"..i,
 * "StanceButton"..i, "PetActionButton"..i, "PossessButton"..i, or actionBarName.."Button"..i
 * for the seven MultiBars.
 */
const ACTION_BUTTON_NAME =
  '(?:ActionButton|StanceButton|PetActionButton|PossessButton|MultiBar(?:BottomLeft|BottomRight|Left|Right|5|6|7)Button)\\d+';
export const PROTECTED_BUTTON_GLOBAL = new RegExp(`^${ACTION_BUTTON_NAME}$`);

/** Their cooldown children, named "$parentCooldown" in ActionButtonTemplate.xml. */
export const PROTECTED_COOLDOWN_GLOBAL = new RegExp(`^${ACTION_BUTTON_NAME}Cooldown$`);

/**
 * The same cooldowns reached as a field of the button rather than by their own name, by the
 * parentKeys ActionButtonTemplate.xml gives them: `<Cooldown parentKey="cooldown">`, plus
 * lossOfControlCooldown and chargeCooldown.
 */
export const COOLDOWN_FIELDS = new Set(['cooldown', 'chargeCooldown', 'lossOfControlCooldown']);

/** The precondition WSL022 reads off a function's snapshot entry. */
export const TRANSLITERATOR_PRECONDITION = 'TransliteratorAllowed';

/**
 * 'Null' or 'Remove' when an ICU transliterator ID runs one of them, else null. A compound ID
 * chains segments with ';', and each may carry a leading [set] filter and a trailing
 * (inverse), as in "NFD; [:Nonspacing Mark:] Remove; NFC". IDs are case-insensitive.
 */
export function refusedTransliterator(id) {
  // Drop the filters first, [set] or \p{property}: a set can hold ';' or '-' of its own.
  const text = String(id);
  const skipTo = (close, from) => {
    const at = text.indexOf(close, from);
    return at < 0 ? text.length : at;
  };
  let bare = '';
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') i = /[pPN]/.test(text[i + 1] ?? '') && text[i + 2] === '{' ? skipTo('}', i) : i + 1;
    else if (text[i] === "'" && depth) i = skipTo("'", i + 1);
    else if (text[i] === '[') depth++;
    else if (text[i] === ']' && depth) depth--;
    else if (!depth) bare += text[i];
  }
  for (const segment of bare.split(';')) {
    const s = segment.trim().replace(/\(.*\)$/, '').trim();
    const target = s.slice(s.lastIndexOf('-') + 1).split('/')[0].trim().toLowerCase();
    if (target === 'null') return 'Null';
    if (target === 'remove') return 'Remove';
  }
  return null;
}

export const COOLDOWN_SUGGESTION =
  'drive your own Cooldown frame instead, or leave the protected one to Blizzard';
export const HOOK_SUGGESTION = 'return early when self:IsProtected(), or call it on a Cooldown frame of your own';

// ----------------------------------------------------------- patch 12.1.7 surface

/**
 * The seven C_Intl helpers that kept SecretArguments = "AllowedWhenTainted" in Patch 12.1.7.
 * All other C_Intl functions taking arguments reverted to "AllowedWhenUntainted".
 */
export const C_INTL_1217_SECRET_ALLOWED = new Set([
  'ToUpper',
  'ToLower',
  'ToTitle',
  'FoldCase',
  'Normalize',
  'FormatNumber',
  'Transliterate',
]);

export const C_INTL_1217_ALLOWED_LIST = [...C_INTL_1217_SECRET_ALLOWED].join(', ');

/** Unit tokens whose UnitGUID() is always a player GUID (never creature, vehicle, pet, or gameobject). */
const GUID_PLAYER_ONLY_UNIT = /^(?:player|party(?:[1-4])?|raid(?:[1-9]|[1-3]\d|40)?)$/i;

export function isPlayerOnlyUnitToken(token) {
  return typeof token === 'string' && GUID_PLAYER_ONLY_UNIT.test(token);
}

export const GUID_SPLIT_CALLS = new Set(['strsplit', 'string.split']);
export const GUID_MATCH_CALLS = new Set(['string.match', 'strmatch']);

/** 1-based GUID hyphen fields carrying realm/server or spawn IDs obfuscated in 12.1.7+. */
export const GUID_OBFUSCATED_FIELDS = new Set([2, 3, 4, 7]);

const GUID_ANCHORED_PREFIX = /^(?:\^|(?:Creature|Vehicle|Pet|GameObject|Cast|Player)%-)/;

/**
 * True when a Lua pattern passed to string.match/guid:match captures realm/server/spawn fields
 * across '-' separators (field #2..#4 or #7, or multiple '-' captures not discarded to '_').
 */
export function guidMatchCapturesRealm(pattern, targetNames = null) {
  const pat = String(pattern);
  const captures = [];
  let segment = 1;
  let inClass = false;
  let depth = 0;

  for (let i = 0; i < pat.length; i++) {
    const ch = pat[i];
    if (inClass) {
      if (ch === '%' && i + 1 < pat.length) i += 1;
      else if (ch === ']') inClass = false;
      continue;
    }
    if (ch === '%' && pat[i + 1] === '-') {
      segment += 1;
      if (depth > 0 && captures.length) captures[captures.length - 1].endSeg = segment;
      i += 1;
      continue;
    }
    if (ch === '%') {
      i += 1;
      continue;
    }
    if (ch === '-' && i > 0 && pat[i - 1] === ')') {
      segment += 1;
      if (depth > 0 && captures.length) captures[captures.length - 1].endSeg = segment;
      continue;
    }
    if (ch === '[') {
      inClass = true;
      if (pat[i + 1] === '^') i += 1;
      if (pat[i + 1] === ']') i += 1;
      continue;
    }
    if (ch === '(') {
      if (pat[i + 1] === ')') {
        i += 1;
        continue;
      }
      if (depth === 0) captures.push({ startSeg: segment, endSeg: segment });
      depth += 1;
    } else if (ch === ')' && depth > 0) {
      depth -= 1;
      if (depth === 0 && captures.length) captures[captures.length - 1].endSeg = segment;
    }
  }

  if (!captures.length) return false;
  const anchored = GUID_ANCHORED_PREFIX.test(pat);
  const hasHyphen = segment > 1;
  if (!hasHyphen && !anchored) return false;

  const overlapsObfuscated = (c) => {
    for (let s = c.startSeg; s <= c.endSeg; s++) {
      if (GUID_OBFUSCATED_FIELDS.has(s)) return true;
    }
    return false;
  };
  const kept = (idx) => !targetNames || (idx < targetNames.length && targetNames[idx] !== '_');

  if (anchored || (captures.length >= 2 && hasHyphen)) {
    return captures.some((c, i) => overlapsObfuscated(c) && kept(i));
  }
  return captures.some((c, i) => c.endSeg > c.startSeg && kept(i));
}

/**
 * Decide how a boolean test on a secret should be reported.
 * Returns 'error' when the documented type is bool, null when it is a documented non-bool
 * (the wiki allows it), and 'warning' when the type is unknown.
 */
export function booleanTestSeverity(type, structures = {}) {
  if (type === 'bool' || type === 'boolean') return 'error';
  if (!type) return 'warning';
  if (NON_BOOL_TYPES.has(type)) return null;
  if (type.startsWith('kstring') || type.startsWith('cstring')) return null;
  // A documented structure or table is never a boolean, so testing it is permitted.
  if (type === 'table' || Object.prototype.hasOwnProperty.call(structures, type)) return null;
  return 'warning';
}
