<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-dark.svg">
    <img alt="wow-secret-lint: Static analysis for WoW retail addons" src=".github/assets/banner-light.svg" width="100%">
  </picture>
</p>

<p align="center">
  <a href="#quick-start">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/btn-1-dark.svg">
      <img alt="INSTALL / CLI" src=".github/assets/btn-1-light.svg" height="34">
    </picture>
  </a>&nbsp;
  <a href="#github-action">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/btn-2-dark.svg">
      <img alt="GITHUB ACTION" src=".github/assets/btn-2-light.svg" height="34">
    </picture>
  </a>&nbsp;
  <a href="https://github.com/Booyaka101/wow-secret-lint/releases/tag/v1.14.0">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/btn-3-dark.svg">
      <img alt="RELEASE v1.14.0" src=".github/assets/btn-3-light.svg" height="34">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://github.com/Booyaka101/wow-secret-lint/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/Booyaka101/wow-secret-lint/ci.yml?branch=main&style=flat-square&label=CI&labelColor=181816&color=1f6f4a"></a>
  <a href="https://www.npmjs.com/package/wow-secret-lint"><img alt="npm" src="https://img.shields.io/npm/v/wow-secret-lint?style=flat-square&label=npm&labelColor=181816&color=c24d2c"></a>
  <a href="https://github.com/Booyaka101/wow-secret-lint/releases/tag/v1.14.0"><img alt="Release" src="https://img.shields.io/github/v/release/Booyaka101/wow-secret-lint?style=flat-square&label=release&labelColor=181816&color=5c5a54"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-MIT-5c5a54?style=flat-square&labelColor=181816"></a>
  <a href="package.json"><img alt="Node" src="https://img.shields.io/badge/node-%3E%3D20-5c5a54?style=flat-square&labelColor=181816"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a>&nbsp;&middot;&nbsp;<a href="#pipeline">Pipeline</a>&nbsp;&middot;&nbsp;<a href="#github-action">GitHub Action</a>&nbsp;&middot;&nbsp;<a href="#rules">Rules</a>&nbsp;&middot;&nbsp;<a href="#telemetry">Telemetry</a>&nbsp;&middot;&nbsp;<a href="#reference">Reference</a>
</p>

Static analysis for World of Warcraft **retail** addons. It maps where your Lua touches Blizzard's secret-value API, and hard-fails your build on the things Blizzard documents as certain to break.

Patch 12.0 introduced [secret values](https://warcraft.wiki.gg/wiki/Secret_Values). A lot of the API now hands your addon a value you are allowed to store, pass around and print, but not to do arithmetic on, compare, index, call, or measure with `#`. Patch 12.1 (Curse of Ula'tek, live 2026-08-11) [widened that surface enormously](https://warcraft.wiki.gg/wiki/Patch_12.1.0/API_changes): every `UnitAura` API returns full secrets or nil while auras are secret, seventeen unit identity APIs joined them, and the new AuraButton/AuraContainer frames carry forbidden aspects. Patch 12.1.5 [added two more forbidden aspects and closed the cooldown APIs](https://warcraft.wiki.gg/wiki/Patch_12.1.5/API_changes), and its build 69952 let secret text into most of `C_Intl`. Patch 12.1.7 (Echoes of the Worldcore, live 2026-12-01/02) [narrowed `C_Intl` back down to seven formatting/case helpers and obfuscated server and spawn IDs in non-player GUIDs](https://warcraft.wiki.gg/wiki/Patch_12.1.7/API_changes). When tainted code does something disallowed, the wiki is blunt about the result:

> When an operation that is not allowed is performed, the result will be an **immediate** Lua error.

The failure is invisible until it happens at runtime, in someone else's game, in a stack trace that points at a Blizzard file:

```
...UIWidgets/Blizzard_UIWidgetTemplateTextWithState.lua:35: attempt to perform arithmetic
on local 'textHeight' (a secret number value, while execution tainted by 'KkthnxUI')
```

That one is [KkthnxUI#121](https://github.com/Kkthnx-Wow/KkthnxUI/issues/121), filed 2026-08-23. The identical trace was filed the same week against a completely unrelated addon, [aura-questor#68](https://github.com/lucascodev/aura-questor/issues/68). Both are in this repo's regression corpus.

`wow-secret-lint` reads Blizzard's own generated API documentation, tracks which of your locals hold a secret, and tells you where you touch one.

**It reports, it does not accuse.** The rules that fail your build by default are the ones Blizzard states outright: `WSL008` (combat log registration errors), the 12.1 rules `WSL012`/`WSL013` (aura and identity APIs "will now either return full secrets or nil when called by addons"), `WSL014` (the symbol no longer exists) and `WSL017` (forbidden aspects), and the 12.1.5 rules `WSL019`/`WSL020` (the two new forbidden aspects) and `WSL021` (protected cooldown frames). The 12.0-era `SecretReturns` tier stays a warning, because whether those APIs really hand a secret to tainted code on every call is not something static analysis can confirm; run `--strict` to gate on it. [The reasoning is spelled out below](#the-open-question-on-severity) and it is worth two minutes before you wire this into CI.

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/demo-dark.svg">
    <img alt="wow-secret-lint terminal replay catching WSL012 on Core/Auras.lua and passing under --patch=12.0" src=".github/assets/demo-light.svg" width="100%">
  </picture>
</p>

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg">
    <img alt="" src=".github/assets/divider-light.svg" width="100%">
  </picture>
</p>

<a id="quick-start"></a>
## Quick Start

```bash
npm install --save-dev wow-secret-lint
# or run it once
npx wow-secret-lint ./MyAddon
```

Node 20 or newer. No network access during a lint run: the API snapshot is vendored in the package.

### Usage

Point it at an addon folder and it reads the `.toc` files to decide which Lua to analyse, in load order, following `<Script>` and `<Include>` entries in any listed `.xml`.

Discovery is flavour-aware. If the folder has no `.toc` it descends up to three levels to find one, which is how most repos are laid out. A `.toc` counts as retail when any of its `## Interface` ids is a retail one. WoW Forever's `16001` counts too, since Forever runs the retail client with secret values. A folder whose every `.toc` targets Classic is skipped with a message rather than scanned. Only when there is no `.toc` anywhere does it fall back to walking every `.lua`, and it says so when it does.

```bash
npx wow-secret-lint ./MyAddon
```

`Core/UnitFrame.lua`:

```lua
local hp = UnitHealth("target")
local max = UnitHealthMax("target")
local pct = hp / max * 100
if hp < max then frame:Show() end
frame.text:SetText(string.format("%s hp", hp))
```

```
$ npx wow-secret-lint Core/UnitFrame.lua
Core/UnitFrame.lua:3:13  warning  WSL001  arithmetic on a secret value: 'hp' derives from UnitHealth() (SecretReturns=true)
Core/UnitFrame.lua:4:4   warning  WSL002  comparison of a secret value: 'hp' derives from UnitHealth() (SecretReturns=true)
0 errors, 2 warnings
```

Exit code 0: these are reported, not gated. `--strict` turns the same two into errors and exit 1. Line 5 is deliberately silent: the wiki says calling `string.format` with a secret is fine, so flagging it would be a false positive.

Add the guard and it goes quiet:

```lua
if not issecretvalue(hp) and not issecretvalue(max) then
    local pct = hp / max * 100
    if hp < max then frame:Show() end
end
```

```
$ npx wow-secret-lint Core/Guarded.lua
0 errors, 0 warnings
```

Exit code 0.

### Example fix (`--fix` / manual guard)

```diff
  local hp = UnitHealth("target")
  local max = UnitHealthMax("target")
- local pct = hp / max * 100
- if hp < max then frame:Show() end
+ if not issecretvalue(hp) and not issecretvalue(max) then
+     local pct = hp / max * 100
+     if hp < max then frame:Show() end
+ end
  frame.text:SetText(string.format("%s hp", hp))
```

<details>
<summary><strong>Worked examples: Patch 12.1 aura surface (WSL012)</strong></summary>

The most common aura pattern in retail addons stopped working in 12.1. Per the [12.1 API changes](https://warcraft.wiki.gg/wiki/Patch_12.1.0/API_changes): *"APIs like GetUnitAuras and GetUnitAuraInstanceIDs will return a secret vector, meaning addon code will not be able to determine how many auras it contains or iterate through it."* `Core/Auras.lua`:

```lua
local auras = C_UnitAuras.GetUnitAuras('player'); for i = 1, #auras do print(auras[i].name) end
```

```
$ npx wow-secret-lint Core/Auras.lua
Core/Auras.lua:1:63  error  WSL012  length operator (#) on a secret value: 'auras' derives from C_UnitAuras.GetUnitAuras(), secret in 12.1 while auras are secret (combat, encounters, M+, PvP); show auras with an AuraContainer (AddAuraGroup/AddAuraSlot) instead
Core/Auras.lua:1:78  error  WSL012  indexed access on a secret value: 'auras' derives from C_UnitAuras.GetUnitAuras(), secret in 12.1 while auras are secret (combat, encounters, M+, PvP); show auras with an AuraContainer (AddAuraGroup/AddAuraSlot) instead
2 errors, 0 warnings
```

Exit code 1. Under `--patch=12.0` the same file reports zero findings and exits 0, because the pre-12.1 API really did return an iterable table. `if auras then` stays silent under both, since nil-checking the return is the sanctioned pattern.

None of this comes from Blizzard's generated documentation, which carries no marker for aura secrecy. The 12.1 behaviour is published only in the patch notes, so these rules seed their taint from a list transcribed there, and `--patch` selects whether that list is active.

</details>

<details>
<summary><strong>Worked examples: Patch 12.1.5 forbidden aspects &amp; protected cooldowns (WSL019-WSL021)</strong></summary>

Patch 12.1.5 gave `CustomAuraButton` Pandemic-triggered animations, and paid for them with two new forbidden aspects: *"`QueryAnimationProgress`: prevents querying the progress of an animation or whether it is running"* and *"`AddAnimations`: prevents animations from being added or reparented."* The same notes close the cooldown APIs: *"the `SetCooldown` and `Clear` cooldown APIs can no longer be called from tainted code when the cooldown frame itself is protected."*

`Core/Pandemic.lua` builds a glow the documented way and then keeps poking it:

```lua
local group = glow:CreateAnimationGroup()
local fade = group:CreateAnimation("Alpha")
fade:SetDuration(0.5)

button:AddPandemicActiveAnimation(group)

if group:IsPlaying() then group:Stop() end
group:CreateAnimation("Scale")
```

`Core/Cooldowns.lua` drives one of Blizzard's action buttons:

```lua
local cooldown = _G["ActionButton1Cooldown"]
cooldown:SetCooldown(GetTime(), 10)
```

```
$ npx wow-secret-lint ./PandemicGlow
Core/Cooldowns.lua:2:1  error  WSL021  cooldown:SetCooldown() cannot be called from tainted code in 12.1.5 because the cooldown frame itself is protected; drive your own Cooldown frame instead, or leave the protected one to Blizzard
Core/Pandemic.lua:10:4  error  WSL019  querying the progress or running state of an animation group registered with a Pandemic trigger is disallowed by its QueryAnimationProgress forbidden aspect: group:IsPlaying()
Core/Pandemic.lua:11:1  error  WSL020  adding an animation to an animation group registered with a Pandemic trigger is disallowed by its AddAnimations forbidden aspect: group:CreateAnimation()
3 errors, 0 warnings
```

Exit code 1. The first five lines of `Core/Pandemic.lua` are Blizzard's own sample from the 12.1.5 notes and stay silent: building a group and filling it is fine, and the aspects arrive with the `AddPandemicActiveAnimation` call. `--patch=12.1` reports nothing at all in either file.

If your `.toc` is still on an older interface, `--patch=auto` reads the number and checks the surface that addon actually ships against:

```
$ npx wow-secret-lint --patch=auto ./OldAddon    # ## Interface: 120100
0 errors, 0 warnings
```

</details>

<details>
<summary><strong>Worked examples: Patch 12.1.7 C_Intl lockdown &amp; GUID obfuscation (WSL006, WSL024)</strong></summary>

Patch 12.1.7 revoked secret-value support from most `C_Intl` APIs (including `CompareStrings`, `IsNormalized`, and `GetDisplayName`) while keeping seven helpers (`ToUpper`, `ToLower`, `ToTitle`, `FoldCase`, `Normalize`, `FormatNumber`, and `Transliterate`), and replaced server and spawn IDs in creature, vehicle, pet, and gameobject GUIDs with session-only obfuscated values.

`Core/Intl.lua`:

```lua
local name = UnitSpellTargetName('target')
local upper = C_Intl.ToUpper(name)
local cmp = C_Intl.CompareStrings(name, 'Boss')
```

`Core/Guid.lua`:

```lua
local _, _, _, realmId = strsplit('-', UnitGUID('target'))
```

```
$ npx wow-secret-lint test/fixtures/worked-example-1217
test/fixtures/worked-example-1217/Core/Guid.lua:1:26  warning  WSL024  parsing a realm or server ID from UnitGUID('target') with strsplit() returns obfuscated values in Patch 12.1.7+ for creature, vehicle, pet, and gameobject GUIDs (only player, party, and raid GUIDs keep real realm IDs)
test/fixtures/worked-example-1217/Core/Intl.lua:3:35  warning  WSL006  secret value passed to C_Intl.CompareStrings(), where Patch 12.1.7 removed secret-value support from C_Intl.CompareStrings (only ToUpper, ToLower, ToTitle, FoldCase, Normalize, FormatNumber, Transliterate accept secrets): 'name' derives from UnitSpellTargetName() (SecretReturns=true)
0 errors, 2 warnings
```

Under `--patch=12.1.5` the same addon reports `0 errors, 0 warnings`. Note that `UnitName()` is in the conditional tier (`SecretWhenUnitNameIdentityRestricted`), so passing `UnitName('target')` to `C_Intl.CompareStrings` reports `WSL006` when `--conditional=warn` (or `error`) is enabled.

</details>

<details>
<summary><strong>Gating CI on new findings only (--baseline / --write-baseline)</strong></summary>

Nine of the twelve addons measured below fail CI on the default settings, some with over a hundred findings. Nobody adopts a linter that way. Record what is there today and gate on what is new:

```bash
npx wow-secret-lint ./MyAddon --write-baseline=wow-secret-lint.baseline.json
npx wow-secret-lint ./MyAddon --baseline=wow-secret-lint.baseline.json
```

```
$ npx wow-secret-lint --strict --baseline=baseline.json Core/UnitFrame.lua
2 findings suppressed by baseline baseline.json
0 errors, 0 warnings
```

The baseline keys each finding on file, rule and message with a count, never on line and column, so editing code above a known finding does not resurface it. The message already names the value and the API it came from, which is what makes that stable. A third identical finding in a file that had two is reported; an entry that matches nothing any more is counted and the summary line says to re-record. Paths are relative to where you run, so record and lint from the same directory. Commit the file next to your `.toc`; the GitHub Action takes it through the `baseline` input.

</details>

<details>
<summary><strong>Verified autofix (--fix / --fix-dry-run / --verify-sim)</strong></summary>

For high-confidence secret-taint findings (`WSL001`-`WSL007`, `WSL010`, `WSL012`, `WSL013`, `WSL022`), `--fix-dry-run` previews and `--fix` applies verified rewrites:

```bash
npx wow-secret-lint --strict --fix-dry-run ./MyAddon
npx wow-secret-lint --strict --fix ./MyAddon
npx wow-secret-lint --strict --fix --verify-sim=../wow-addon-sim/wow-addon-sim.mjs ./MyAddon
```

Two rewrite families are synthesized using exact AST character ranges so surrounding formatting and comments stay intact:

- **`C_CurveUtil` zero-branch rewrites** for secret boolean color/alpha branches (`SetTextColor`, `SetVertexColor`, `SetStatusBarColor`, `SetColorTexture`, `SetAlpha`), using `C_CurveUtil.EvaluateColorFromBoolean` and `C_CurveUtil.EvaluateColorValueFromBoolean`. Numeric threshold ladders fall back to `issecretvalue(...)` guards because `LuaColorCurveObject:Evaluate`/`EvaluateUnpacked` are `AllowedWhenUntainted`.
- **Safe `issecretvalue(...)` guards** for remaining taint findings, hoisting `local` declarations so lexical scope is preserved, using early-exit guards before `return`, and widening multi-operand guards when re-analysis reveals another secret operand on the same statement.

Every synthesized edit is verified in a closed loop before acceptance: the patched source is re-parsed with `luaparse`, re-analyzed under the same cross-file `.toc` context to prove the target finding clears with zero new findings introduced, and optionally executed through `wow-addon-sim` (`--verify-sim`). Any edit that fails verification is rejected and reported cleanly without touching disk. Non-guardable rules (`WSL008`, `WSL014`, `WSL018`, `WSL024`, etc.) are left untouched and reported as not auto-fixable.

</details>

<details>
<summary><strong>Exit codes &amp; WoW Forever removal suppression</strong></summary>

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | no error-severity findings. Warnings alone never fail the build |
| 1 | at least one error, or warnings above `--max-warnings` |
| 2 | a file failed to parse, or a usage/runtime failure |

### WoW Forever and the removal list

Forever has secret values, so every secret rule applies to it unchanged. What it did not inherit is retail's *removals*. Of the symbols the 12.1 notes list as removed, a good many are still present in the Forever client: `GetWeaponEnchantInfo`, `GetInventorySlotInfo`, `getglobal` and `setglobal` among them. Reporting those against a Forever addon points at a function sitting right there in the client.

So when every `## Interface` id a target declares is a Forever one, `WSL014`-class findings are checked against the Forever client before being reported, and suppressed for symbols it still has. A `.toc` that lists a retail id as well (`## Interface: 120100, 16001`) keeps them, because that file does load on a client where the symbol is genuinely gone. The JSON report names which surface was used in its `flavour` field.

The presence data in `data/forever-presence.json` is a scan of a running Forever client, not generated documentation, so it carries no type or secrecy information and is used for nothing but this existence question. Rebuild it with:

```bash
node dist/scripts/forever-presence.js <forever_api.json>
```

</details>

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg">
    <img alt="" src=".github/assets/divider-light.svg" width="100%">
  </picture>
</p>

<a id="pipeline"></a>
## Pipeline

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/pipeline-dark.svg">
    <img alt="wow-secret-lint 5-stage analysis pipeline: Discover, Parse, Analyze, Baseline/Fix, Report" src=".github/assets/pipeline-light.svg" width="100%">
  </picture>
</p>

Each run walks retail `.toc` manifests and XML `<Script>`/`<Include>` entries in load order, parses Lua with `luaparse` (retrying WoW's Lua 5.2 `break;` form on syntax fallback), runs 2-pass bounded-lattice taint summaries against the vendored Blizzard API snapshot (`12.1.7` build `71586`), optionally applies count-based baselines or closed-loop verified autofixes, and emits `stylish`, `json`, or GitHub annotation output.

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg">
    <img alt="" src=".github/assets/divider-light.svg" width="100%">
  </picture>
</p>

<a id="github-action"></a>
## GitHub Action

If you already run [BigWigsMods/luacheck](https://github.com/BigWigsMods/luacheck), this sits next to it. Two lines:

```yaml
jobs:
  luacheck:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - name: Luacheck linter
        uses: BigWigsMods/luacheck@main
        with:
          args: -q
+     - name: Secret value linter
+       uses: Booyaka101/wow-secret-lint@v1
```

Findings render as pull request annotations on the exact line, plus a table in the job summary.

Inputs:

| Input | Default | Description |
| --- | --- | --- |
| `path` | `.` | addon folder, `.toc`, or `.lua`. Several allowed, space separated |
| `patch` | `12.1.7` | patch surface to check; an older value pins that rule set, `auto` reads the addon `.toc` |
| `baseline` | `""` | path to a file written with `--write-baseline`; only findings not in it are reported |
| `args` | `""` | extra CLI arguments, e.g. `--conditional=warn --disable=WSL011` |
| `format` | `github` | `github`, `stylish`, or `json` |

Outputs: `errors`, `warnings`. Read them off the step:
`${{ steps.<id>.outputs.errors }}`.

<details>
<summary><strong>Runner requirements (Node 24)</strong></summary>

`action.yml` declares `runs.using: node24`. GitHub removes Node 20 from the
Actions runners on **2026-09-23**, and an action still declaring `node20` does
not launch after that: the runner cannot find the interpreter, so the step fails
before the linter runs. Runners have defaulted to Node 24 since 2026-06-16.

Two runner setups cannot run Node 24:

- **macOS 13.4 and older**, including a `macos-13` runner not patched past 13.4.
  Node 24 requires macOS >= 13.5. `macos-14` and later are fine.
- **ARM32 self-hosted runners** (`linux/arm`, armv7l). Node.js publishes no
  `linux-armv7l` build for 24 at all, and armv7 was downgraded to Experimental
  in Node 24. ARM64 is unaffected.

This applies to the Action only. The CLI still runs on Node 20 or newer, so
`npx wow-secret-lint` on an ARM32 box is unaffected.

</details>

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg">
    <img alt="" src=".github/assets/divider-light.svg" width="100%">
  </picture>
</p>

<a id="rules"></a>
## Rules

Every rule maps to one sentence Blizzard publishes. `wow-secret-lint --rules` prints the table with the source for each. WSL008, WSL012, WSL013, WSL014, WSL017, WSL018, WSL019, WSL020, WSL021 and WSL023 fail a build by default; the rest are warnings.

| Rule | Severity | What it catches |
| --- | --- | --- |
| WSL001 | warning, error with `--strict` | arithmetic on a secret value |
| WSL002 | warning, error with `--strict` | relational or equality comparison of a secret value |
| WSL003 | warning, error with `--strict` | calling a secret value as if it were a function |
| WSL004 | warning, error with `--strict` | length operator `#` on a secret value |
| WSL005 | warning, error with `--strict` | indexed access, indexed assignment, or a secret used as a table key |
| WSL006 | warning, error with `--strict` | secret passed to an API whose `SecretArguments` does not allow it |
| WSL007 | warning, error with `--strict` | boolean test on a secret whose documented return type is `bool` |
| WSL008 | error | registering `COMBAT_LOG_EVENT` or `COMBAT_LOG_EVENT_UNFILTERED` |
| WSL009 | warning | secret crosses into a function in this file that never guards it |
| WSL010 | warning | conditionally secret value used with no guard anywhere in scope |
| WSL012 | error | 12.1: `#`, iteration, indexing or table-key use of a secret aura vector |
| WSL013 | error | 12.1: arithmetic, comparison or boolean test on a secret unit identity value |
| WSL014 | error | 12.1: removed or renamed symbol; each message names the replacement |
| WSL015 | warning | 12.1: deprecated `getglobal`/`setglobal` |
| WSL016 | warning | 12.1: `showCountdownFrame` passed to a private-aura API |
| WSL017 | error | 12.1: forbidden-aspect operation on an AuraButton or AuraContainer |
| WSL018 | error | 12.1: call of an aura API reached by index, slot or instance id |
| WSL019 | error | 12.1.5: querying the progress or running state of an animation that carries `QueryAnimationProgress` |
| WSL020 | error | 12.1.5: adding or reparenting an animation on a group that carries `AddAnimations` |
| WSL021 | error | 12.1.5: `SetCooldown`/`Clear` on a cooldown frame Blizzard protects |
| WSL022 | warning | 12.1.5: secret text passed to `C_Intl.Transliterate` with a `Null` or `Remove` transliterator |
| WSL023 | error | 12.0: `HookScript`/`SetScript` for a tooltip script the Midnight rewrite removed |
| WSL024 | warning | 12.1.7: parsing a realm or server ID from a creature, vehicle, pet, or gameobject GUID returns obfuscated values |

WSL008 comes from the [12.0.0 API changes](https://warcraft.wiki.gg/wiki/Patch_12.0.0/API_changes): *"COMBAT_LOG_EVENT and COMBAT_LOG_EVENT_UNFILTERED will error when trying to register them."* Use `COMBAT_LOG_EVENT_INTERNAL_UNFILTERED` or the `C_CombatLog` namespace.

WSL011 is retired, with the theory corrected by live play. `tostring` on a secret neither errors nor launders: the call is safe and the result still carries the secret marker, so comparing it errors in the live client while passing it to a display sink (`SetText`, `string.format`) renders fine. The analyzer models exactly that: tostring propagates taint to its result, so downstream compares fire WSL002 and downstream display stays clean. The id stays unused.

WSL023 is the one rule whose trigger was confirmed by a crash rather than a sentence in the 12.x notes: `OnTooltipSetUnit` was deprecated in 10.0.2 and removed with the Midnight tooltip rewrite, and hooking it errors on the live client. The four `OnTooltipSet*` writes are flagged unless a `HasScript` guard covers the call, the workaround WhyHidden ships. `OnTooltipCleared` is deliberately absent from the list because nothing shows it was removed.

<details>
<summary><strong>The 12.1 rules in detail (WSL012-WSL018)</strong></summary>

**WSL012** taints `C_UnitAuras.GetUnitAuras`, `GetUnitAuraInstanceIDs`, `GetAuraSlots`, the by-index/slot/instance queries (`GetAuraDataByIndex`, `GetAuraDataBySlot`, `GetAuraDataByAuraInstanceID`, `GetBuffDataByIndex`, `GetDebuffDataByIndex`) and the by-spell lookups (`GetAuraDataBySpellName`, `GetUnitAuraBySpellID`, `GetPlayerAuraBySpellID`, `GetCooldownAuraBySpellID`), since the notes say all of the UnitAura APIs return full secrets or nil. The by-index family additionally Lua-errors at the call itself while auras are secret, so any downstream use of its result is broken either way. Boolean tests on aura returns are never flagged: the value is a table or nil, and nil-checking it is how the new contract is meant to be consumed. The guard idiom DBM and BigWigs actually ship, `if not aura or issecretvalue(aura.name) then return end`, is credited in full: indexing one field inside a guard call is the test itself, and a guard naming any field vouches for the whole aura. Auras Blizzard explicitly flags as non-secret still come back readable; static analysis cannot know which spell IDs those are, so an unguarded read of one is still reported.

**WSL013** covers every unit API the 12.1 notes name: `UnitClass`, `UnitClassBase`, `UnitRace`, `UnitSex`, `UnitSexBase`, `UnitIsOwnerOrControllerOfUnit`, `UnitPhaseReason`, `UnitGroupRolesAssigned`, `UnitGroupRolesAssignedEnum`, `UnitIsRaidOfficer`, `UnitInRaid`, `UnitIsPVP`, `UnitIsGroupLeader`, `UnitIsGroupAssistant`, `UnitLeadsAnyGroup`, `UnitGetAvailableRoles`, plus `UnitIsCharmed`/`UnitIsPossessed` which follow aura secrecy rather than identity. Every one of them also carries `SecretWhenUnitIdentityRestricted` in Blizzard's generated docs, so the notes and the docs agree. The findings come out of the same arithmetic, comparison and boolean-test checkers as WSL001/002/007; only the rule id and severity differ.

A literal `"player"` token is exempt, since a unit is never secret to itself, and the charm pair is additionally exempt for `"pet"` and `"vehicle"`, which the notes state outright. The token is resolved through a constant, so `local PLAYER = "player"` then `UnitClass(PLAYER)` is exempt too, and the exemption is dropped as soon as the variable is reassigned. A variable token is never exempt, because it can name an arena opponent.

The seventeenth API in that list, `GetInspectSpecialization`, is not here: the global was removed in the same patch, so it is a WSL014 finding pointing at `C_SpecializationInfo.GetInspectSpecialization`.

**WSL014** covers every symbol 12.1 removed or renamed: the two renames the notes spell out (`UIParentLoadAddOn` to `LoadAddOnWithErrorHandling`, `CanAccessObject` to `FrameScriptObject:CanBeAccessedInContext`), and all 19 entries of the Removed column of the patch's global function table. The count in that table header is what pins the list, so it is complete rather than a sample.

A replacement is named only where the notes state the rename outright, or where a bare global moved into a namespace under the same name and the target is present in the generated docs: `CanSurrenderArena` to `C_PvP.CanSurrenderArena`, `GetInspectSpecialization` to `C_SpecializationInfo.GetInspectSpecialization`, `GetInventorySlotInfo` to `C_PaperDollInfo.GetInventorySlotInfo`, and the private-aura sound pair to `C_UnitAuras.AddAuraSound`/`RemoveAuraSound`. The rest say only that the symbol is gone. Inventing a replacement would be worse than admitting there is none, and a same-name match across unrelated namespaces is a coincidence rather than a migration.

`SecureAuraHeaderTemplate` is caught both in a `CreateFrame` template list and in an XML `inherits` attribute, including comma-separated lists. Referencing `UIParentLoadAddOn` without calling it is not flagged, because `if UIParentLoadAddOn then` is how you feature-detect the old client.

**WSL016** exists because this one fails silently: `showCountdownFrame` was renamed `showCooldownFrame` in the private-aura anchor structures, the old field is ignored, and the cooldown swipe just stops appearing with no error to trace. It is caught both inline and through a local args table.

The rename is the minimal fix, but it is probably not the one you want. Reporting this to oUF ([#888](https://github.com/oUF-wow/oUF/issues/888)) produced a useful answer: private auras are unofficially deprecated as of 12.1, the whole element is slated for removal, and existing private auras are now surfaced through aura containers anyway. Blizzard's `Blizzard_AuraContainerSources.lua` carries `AuraContainerPrivateAuraSource` and reaches them via `C_UnitAurasPrivate.GetAllPrivateAuraInstanceIDs`, so a container shows them without a private aura anchor at all. If you are touching this code, migrate rather than rename. The rule reports it as a warning for exactly that reason.

**WSL018** is the one that catches code WSL012 cannot. The notes say the by-index, by-slot and by-instance-id aura APIs *"will Lua error when called by addons while auras are secret"*, so the call is the failure, not what you do with the result. It therefore fires even where the result is guarded perfectly. BigWigs is the worked example: it has zero WSL012 findings because it guards every aura it reads, and four WSL018 findings because it still reaches those auras through `GetAuraDataByIndex`. Guarding the result cannot save a call that already threw. The `C_TooltipInfo` aura calls are included, but their returns are not treated as secret vectors, because the notes make no claim about their shape.

**WSL017** knows a local is an AuraContainer or AuraButton when it comes from `CreateFrame("AuraContainer", ...)`/`CreateFrame("AuraButton", ...)` or arrives as the `initializeFrame` callback parameter of `AddAuraGroup`/`AddAuraSlot`/`AddItemEnchantment`, and it follows the value into a table field, so `self.buttons[i] = button` keeps the type. On those it flags `SetScript`/`HookScript`, event registration, input calls (`EnableMouse`, `RegisterForClicks`, `Click`, ...) and focus queries (`IsMouseOver`, ...), naming the forbidden aspect each one trips. Construction itself is never flagged.

</details>

<details>
<summary><strong>The 12.1.5 rules in detail (WSL019-WSL022)</strong></summary>

**WSL019** and **WSL020** are the two forbidden aspects 12.1.5 added. The notes name them outright: *"`QueryAnimationProgress`: prevents querying the progress of an animation or whether it is running"* and *"`AddAnimations`: prevents animations from being added or reparented"*. Unlike the 12.1 aura rules, this surface is in Blizzard's generated documentation, so the method lists are not transcribed by hand: every affected method carries `ChecksForbiddenAspects`, and the snapshot keeps them keyed by widget system. That is 8 methods on `SimpleAnimAPI` and 8 on `SimpleAnimGroupAPI` for `QueryAnimationProgress`, and `SimpleAnimGroupAPI:CreateAnimation` plus `SimpleAnimAPI:SetParent` for `AddAnimations`. The second of those is the "or reparented" half, and it is checked on the `parent` argument rather than on the receiver.

The aspects are applied when an animation group is registered with a Pandemic trigger, which is what the notes mean by *"two new forbidden aspects were added to support this"* and *"animations used by Pandemic triggers also gain the existing `ChangeAnimationTarget` forbidden aspect"*. Blizzard's own sample in those notes builds the group, adds its animations, and registers it last, so an addon that follows that order is silent. Everything after `AddPandemicEnterAnimation`/`AddPandemicActiveAnimation`/`AddPandemicLeaveAnimation` is not:

```lua
local group = glow:CreateAnimationGroup()
local fade = group:CreateAnimation("Alpha")   -- fine, the group is still yours
button:AddPandemicActiveAnimation(group)      -- from here the client owns it

if group:IsPlaying() then end                 -- WSL019
group:CreateAnimation("Scale")                -- WSL020
```

Tracking follows the group through aliases, into a table field, and onto the animations that were already inside it when it was registered, and drops it the moment the local is reassigned. Guards do not silence either rule, for the same reason they do not silence WSL018: the call itself is what errors.

**WSL021** covers *"the `SetCooldown` and `Clear` cooldown APIs can no longer be called from tainted code when the cooldown frame itself is protected"*. The six methods are the ones Blizzard newly marked `IsProtectedFunction = true` on `FrameAPICooldown` in 12.1.5 and marked on none of them in 12.1: `SetCooldown`, `SetCooldownDuration`, `SetCooldownFromDurationObject`, `SetCooldownFromExpirationTime`, `SetCooldownUNIX` and `Clear`. Reading a protected cooldown is untouched, and so is a cooldown frame your addon created.

A cooldown counts as protected in two cases. It is one of Blizzard's action-button cooldowns, named directly, reached through `_G[...]` including a name built by concatenation with a numeric loop counter (`"ActionButton" .. i .. "Cooldown"` resolves), or reached as the `cooldown`/`chargeCooldown`/`lossOfControlCooldown` field of the button. A local or parameter that happens to share one of those names is left alone. The button names come from `Blizzard_ActionBar/Shared/ActionBar.lua`, which names each one `"ActionButton"..i`, `"StanceButton"..i`, `"PetActionButton"..i`, `"PossessButton"..i` or `actionBarName.."Button"..i` for the seven MultiBars, and `ActionButtonTemplate.xml` names the cooldown child `$parentCooldown` with `parentKey="cooldown"`. Or your own `Cooldown` inherits a `Secure*Template`, which is what "explicitly specified as protected at the time of creation" means for an addon.

The other way to reach a protected cooldown is not to name it at all. OmniCC and its relatives do `hooksecurefunc(getmetatable(ActionButton1Cooldown).__index, "SetCooldown", handler)`, which installs the handler on the Cooldown widget type itself, so it runs for every cooldown in the game including the protected ones. Inside such a handler the first parameter is treated as a cooldown that may be protected, and a protected method called on it is reported. `hooksecurefunc(ActionButton1Cooldown, ...)` on the frame directly counts too, `local mt = getmetatable(x).__index` is followed, and a `Cooldown` the addon created works as the metatable source, since the metatable is shared. The correct guard is recognised: `if self:IsProtected() then return end` clears the frame for the rest of the block. `IsForbidden()` does not, because forbidden and protected are different properties. OmniCC itself is clean under this, as it should be: its handlers hand the call to a proxy `Cooldown` frame of their own rather than calling `self`.

A cooldown your addon parents to a secure button is **not** protected, and that took a false positive to get right. `ScriptRegion:IsProtected` says protection travels the other way: *"anchoring or parenting a protected frame to another frame makes that frame implicitly protected as well"*, recursively, so the child is not the one that changes.

```lua
local cd = _G["ActionButton1Cooldown"]
cd:SetCooldown(GetTime(), 10)   -- WSL021
cd:IsPaused()                   -- silent, reading is not a protected function
```

**WSL022** is the one 12.1.5 rule that stays a warning, even under `--strict`. Build 69952 let secret text into `C_Intl.Transliterate` but attached a precondition, `TransliteratorAllowed`: *"Prevents Remove and Null transliterators when used with secret text arguments."* Its `FailureMode` is `ReturnNothing`, so a refused call does not error. It returns nothing and your label goes blank. The rule reads the second argument as an ICU transliterator ID when it is a string literal, a local holding one, or a concatenation of those, and fires when any segment of it targets `Null` or `Remove`: `Any-Null`, `any-remove`, `[:Mn:] Remove`, or a compound ID like the accent stripper below. An ID built at runtime is left alone, since there is nothing to read.

```lua
local name = UnitSpellTargetName("target")
C_Intl.Transliterate(name, "Any-Latin")                              -- fine
C_Intl.Transliterate(name, "NFD; [:Nonspacing Mark:] Remove; NFC")   -- WSL022
```

The same build added two forbidden aspects with no rule behind them: `SetTexture` (checked by `ClearSVG`, `SetColorTexture` and `SetSVG`) and `QueryRotation` (checked by `GetRotation`), all on `SimpleTextureBaseAPI`. The snapshot carries them, but nothing Blizzard publishes says which textures carry those aspects, and guessing would flag every addon that colours its own texture. When that is documented, a rule can read the method list out of the snapshot the way WSL019 and WSL020 do.

Two more 12.1.5 notes change behaviour without leaving anything a static check can pin down. *"Castbar IDs are now unique per unit token, preventing addons from using them to compare units"*, so `castBarID` from `UnitCastingInfo("target")` no longer equals the one from `UnitCastingInfo("focus")` for the same caster. And *"The C_Intl.FindStringMatches and C_Intl.FindBreaks APIs now return 1-based indices"*, so code that added 1 to those byte offsets is now off by one. The snapshot documents neither, and a rule would have to guess which comparison or which `+ 1` was meant. In the corpus, Dominos, LittleWigs and Details' castbar compare a `castBarID` only against one stored for the same unit, which still works, and nothing calls either `C_Intl` function. Check those by hand if your addon relies on them.

</details>

<details>
<summary><strong>The 12.1.7 rules in detail (C_Intl &amp; WSL024)</strong></summary>

**C_Intl secret-value restriction (WSL006).** In 12.1.7, Blizzard reverted `SecretArguments` from `"AllowedWhenTainted"` back to `"AllowedWhenUntainted"` on every `C_Intl` function with arguments except seven: `ToUpper`, `ToLower`, `ToTitle`, `FoldCase`, `Normalize`, `FormatNumber`, and `Transliterate`. Under `--patch=12.1.7`, passing a non-container secret to any other `C_Intl` function (such as `CompareStrings`, `IsNormalized`, or `GetDisplayName`) reports `WSL006`, while `C_Intl.Transliterate` keeps `WSL022` unchanged. Under `--patch=12.1.5`, `CompareStrings` and its 12.1.5 peers remain allowed while `CreateLocaleContext` still reports `WSL006`.

**WSL024** covers the 12.1.7 (and Forever 1.60.1) GUID obfuscation: *"The server ID and spawn ID portions of cast, creature, vehicle, pet, and game object GUIDs have been replaced with obfuscated values."* When a value from `UnitGUID(arg)` flows into `strsplit('-', guid)`, `string.split('-', guid)`, `select(k, strsplit(...))`, a table built as `{strsplit('-', guid)}` and then indexed, or `string.match` / `strmatch` / `guid:match` extracting realm, server, or spawn fields (fields 2, 3, 4, or 7), it emits a warning. Guaranteed player-only tokens (`'player'`, `'party*'`, `'raid*'`) are exempt, and extracting only the unit type (field 1) or NPC ID (field 6, e.g. `local _, _, _, _, _, npcId = strsplit('-', guid)`) stays quiet. Because non-player GUIDs are obfuscated even outside combat when `issecretvalue(guid)` is false, `issecretvalue` guards do not clear `WSL024`, and it stays active for both retail and Forever targets.

It is a warning rather than an error because the obfuscated values *"are stable and unique within the current client session"*. Code that only uses a spawn ID to tell two mobs apart in the same session keeps working. What breaks is comparing the value with another client, saving it, or decoding it, which is exactly what layer detection and server-ID lookups did. WSL024 follows a GUID only from `UnitGUID()` in the same file: a GUID that arrives as a function parameter, from the combat log, or from another file is not tracked.

</details>

<details>
<summary><strong>What it will never flag</strong></summary>

The wiki has an explicit allowed list, and flagging any of it is a false positive that gets a linter uninstalled. Each of these has a passing negative test in `test/`:

- storing a secret in a variable, an upvalue, or as a value in a table
- passing a secret to a Lua function
- concatenating string or number secrets with `..`
- calling `string.concat`, `string.format` or `string.join` with a secret
- boolean tests on non-boolean secrets, e.g. `if UnitHealth(unit) then`

That last one is why WSL007 checks the documented return type before it fires. `UnitInRange` returns a `bool` and is `SecretReturns = true`, so `if UnitInRange(u) then` is an error. `UnitHealth` returns a `number`, so `if hp then` is silent.

</details>

<details>
<summary><strong>Guards &amp; custom wrapper flags</strong></summary>

Taint is cleared inside a branch guarded by `issecretvalue`, `canaccessvalue`, `issecrettable`, `canaccesstable` or `hasanysecretvalues`, by a frame's `HasSecretValues` / `HasSecretAspect`, and at any `scrubsecretvalues` or `secretwrap` boundary. `and`-chains, `else` branches and early returns all work:

```lua
if issecretvalue(hp) then return end
local pct = hp / max * 100          -- silent, the early return guarded it
```

Almost every real addon wraps the raw guards. KkthnxUI ships `IsSecret`, BigWigs ships `self:IsSecret`. Any callee whose name starts with `is`/`has`/`hasany` + `secret`, or `canaccess`, is recognised as a guard automatically. For a wrapper with an unrelated name, pass it explicitly:

```bash
npx wow-secret-lint ./MyAddon --secret-guard=IsLocked --access-guard=CanRead
```

</details>

<details>
<summary><strong>Conditionally secret APIs (--conditional=warn|error)</strong></summary>

Blizzard marks a second tier in the generated docs: functions that return a secret only while a specific restriction is active. `C_Spell.GetSpellCooldown` carries `SecretWhenCooldownsRestricted`; `C_LFGList.GetSearchResultInfo` carries `SecretInChatMessagingLockdown`; `UnitGUID`, `UnitName` and `UnitClass` carry `SecretWhenUnitIdentityRestricted`. In practice that means "secret in PvP, in restricted instances, and for non-player or pet units in combat". Your code works fine right up until it does not.

From `--patch=12.1` on, the identity APIs WSL013 covers are promoted out of this tier and report as errors regardless of the `--conditional` setting. The rest of the tier is **off by default**, because measured against 12 real addons it produces about one warning per Lua file, which is a tax rather than a signal. Turn it on for a deeper audit:

```bash
npx wow-secret-lint ./MyAddon --conditional=warn    # report as warnings
npx wow-secret-lint ./MyAddon --conditional=error   # fail the build on them
```

It is precise about structure fields. Blizzard marks safe fields `NeverSecret = true`, so this reports line 13 and stays quiet on line 10:

```lua
local cooldown = C_Spell.GetSpellCooldown(spellID)
if not cooldown.isEnabled then     -- isEnabled is NeverSecret, silent
    return false
end
if cooldown.startTime ~= 0 then    -- startTime is not, reported
    return false
end
```

```
$ npx wow-secret-lint --conditional=warn Talents.lua
Talents.lua:13:5  warning  WSL002  comparison of a secret value: 'cooldown.startTime' derives from C_Spell.GetSpellCooldown() (conditionally secret: SecretWhenCooldownsRestricted)
0 errors, 1 warning
```

That is [BtWLoadouts#67](https://github.com/Breeni/BtWLoadouts/issues/67), reduced to its shape.

</details>

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg">
    <img alt="" src=".github/assets/divider-light.svg" width="100%">
  </picture>
</p>

<a id="telemetry"></a>
## Telemetry

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/metrics-dark.svg">
    <img alt="Measured corpus findings across 12 real retail WoW addons (1,997 Lua files)" src=".github/assets/metrics-light.svg" width="100%">
  </picture>
</p>

### Measured on real addons

Run against 12 real retail addons (BigWigs, LittleWigs, DBM, WeakAuras, Details, SpartanUI, KkthnxUI, oUF, Bartender4, Premade Groups Filter, BtWLoadouts, AdvancedInterfaceOptions), 1,997 Lua files reachable from a retail `.toc`. Re-measured with 1.11.0 on 2026-12-05:

| Mode | Errors | Warnings | Addons that would fail CI |
| --- | --- | --- | --- |
| `--patch=12.1.7` (default) | 386 | 122 | 9 of 12 |
| `--patch=12.1.7 --strict` | 497 | 11 | 9 of 12 |
| `--patch=12.1.5` | 386 | 122 | 9 of 12 |
| `--patch=12.1` | 386 | 122 | 9 of 12 |
| `--patch=12.0` | 20 | 95 | 3 of 12 |
| `--patch=12.0 --strict` | 111 | 4 | 5 of 12 |

Every row below `12.1.7` is identical to what 1.10.3 reports on the same files, so moving the snapshot to 12.1.7 changed nothing for an addon pinned to an older surface. The 1.10.x rows were higher than the 1.9 numbers this table used to show because of pcall taint propagation and WSL023, not because of any snapshot.

`--patch` pins the rules, not the documentation they read. On the 1.7.0 snapshot the two `12.0` rows were identical to what v1.2.0 reported and the `12.1` rows to what v1.4.2 reported. Build 69952 then documented `C_PvP.GetArenaOpponentSpec` with `SecretReturns = true`, which the legacy `GetArenaOpponentSpec` global resolves to (the notes: *"The GetArenaOpponentSpec API now returns secrets."*), and that one change is the whole difference in every row: four new WSL009 warnings in oUF's arena preparation code and its copies in KkthnxUI and SpartanUI, plus a `specID > 0` comparison in SpartanUI's `oUF_PVPSpecIcons.lua`. Nothing went away, and the `C_Intl` change moved no number, because no addon here passes a secret into `C_Intl`. Everything above the `12.0` rows is the 12.1 surface landing, concentrated exactly where the [PTR forum thread](https://us.forums.blizzard.com/en/wow/t/minicc-and-similar-addons-might-be-partially-broken-in-121/2310937) predicted breakage:

| Rule | Count | Where |
| --- | --- | --- |
| WSL012 | 168 | Details' aura scanning (80), SpartanUI (78), oUF classpower and its copy in KkthnxUI (5 each) |
| WSL013 | 155 | DBM's class-keyed tables (68), BigWigs (33), and role checks across most of the corpus |
| WSL018 | 36 | SpartanUI (18), Details (13), BigWigs (4), KkthnxUI (1) |
| WSL014 | 10 | mostly `GetInventorySlotInfo`, plus `GetInspectSpecialization`, `GetWeaponEnchantInfo` and SpartanUI's `UIParentLoadAddOn` |
| WSL016 | 3 | oUF `privateauras.lua:133` and both copies vendored into KkthnxUI and SpartanUI |
| WSL017 | 0 | no addon in the corpus uses AuraContainers yet; exercised by fixtures |
| WSL019-WSL022 | 0 | see below |
| WSL023 | 1 | BtWLoadouts hooking `OnTooltipSetItem` |
| WSL024 | 0 | see below |

Two numbers are worth reading together. **DBM and BigWigs report no WSL012 at all**, because both already wrap every aura lookup in an `issecretvalue` guard and the analysis credits that idiom. **BigWigs still has four WSL018 findings**, because guarding the result does not help when the call itself is what errors. That pair is the honest summary of where the ecosystem is: the careful addons did the guard work, and the guard work is not enough.

The 12.1.5 rules report **nothing** on this corpus (WSL022 measured on 2026-09-26, the rest on 2026-09-07), and nothing on a second pass on 2026-09-07 over each addon's current HEAD plus OmniCC, Dominos and Blizzard's own interface code: 4,218 more files, zero findings. Cross-file widget typing and metatable-hook awareness, both added in 1.6.0, changed no number in either pass. Four days after the patch, no addon in reach has adopted the Pandemic animation APIs, and none of them drives Blizzard's action-button cooldowns in a way a static reader can see. OmniCC gets closest and is the honest limit of the rule: it hooks `SetCooldown` on `getmetatable(ActionButton1Cooldown).__index` and dispatches through a proxy with the method name as a string, so the frame is never named at the call site. WSL021 sees a protected cooldown only where the file names one.

The 12.1.7 surface also reports **nothing** on this corpus, nor on the current HEADs of the same addons plus OmniCC and Dominos (2,090 files). No addon in reach passes a secret into one of the `C_Intl` functions 12.1.7 closed. And every addon that splits a `UnitGUID()` reads the NPC ID, field 6, which 12.1.7 left alone: `select(6, strsplit("-", guid))` in SpartanUI, KkthnxUI and WeakAuras, `local split = {strsplit("-", guid)}` followed by `split[6]` in Details' LibOpenRaid. The first draft of WSL024 flagged four of those and was wrong on all four; each idiom is now a negative test. DBM's `GetCIDFromGUID` binds field 3 too, but only reads it for player GUIDs, whose realm ID is real. The one place in the corpus that does read an obfuscated field is Details' `pack.lua`, `select(7, strsplit("-", actor.serial))` on a combat-log GUID, which WSL024 does not follow (see the limits below). It uses the spawn ID only within the session, which is still stable there.

A sample of the WSL012/WSL013 findings across every affected repo was read against its source by hand; each one performs an operation the 12.1 notes document as disallowed, on a value those notes document as secret, with no guard in scope. The pre-12.1 findings are unchanged from v1.2.0, where all 110 strict findings were read by hand.

Contamination from Classic-flavour code is 0, checked by resolving every retail `.toc` in each repo and matching it against the findings.

SpartanUI's `libs/oUF_Classic` and `libs/LibClassicDurations` do get flagged and that is correct: its single `.toc` declares `## Interface: 120100, 50504, 38002, 20506, 11509`, so those libraries are listed for retail too. Blizzard's own `BlizzardInterfaceCode` is in the corpus only as a parser stress test, 2,128 retail files with 0 parse errors, since its code runs untainted and cannot violate these rules.

<a id="the-open-question-on-severity"></a>
<details>
<summary><strong>The open question on severity (12.0 SecretReturns tier)</strong></summary>

This section is about the 12.0-era `SecretReturns` tier (WSL001-WSL007 on `UnitHealth` and friends), which stays a warning by default. It does not apply to WSL012/WSL013: those rest on the 12.1 notes stating the behaviour in plain language, not on a documentation marker whose runtime meaning is unconfirmed.

The Secret Values page says functions marked `SecretReturns = true` "unconditionally return secret values", and that is what the error tier is built on. There is evidence pulling the other way and you should know about it.

Searching the issue trackers of DeadlyBossMods, BigWigs, Details and WeakAuras finds **zero** reports mentioning `UnitHealth` and secret values, while this tool flags dozens of `UnitHealth`-derived findings across them. If `UnitHealth` really did hand a secret to tainted code on every call, `UnitHealth(uId) / UnitHealthMax(uId) * 100` in DBM-Core would throw on every boss pull for millions of users, and the trackers would show it.

Three explanations fit, and this project cannot currently tell them apart:

- the documented "unconditionally" is narrower in practice than it reads, and health values are only secret under the same restriction machinery as the `SecretWhen*` markers
- those lines really are throwing and the reports land on Discord and CurseForge rather than GitHub
- the addons are throwing and nobody has traced it back to a specific API yet

Settling it needs someone to run a flagged line in game and watch what happens, which is not something static analysis can do. This is why the default gates on `WSL008` alone. Registration errors are deterministic and documented. Everything else is reported as "this contradicts Blizzard's documentation", which is useful to know and is not the same as "this will break". If you confirm behaviour either way in game, please open an issue. That single data point is worth more than everything else in this README.

</details>

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg">
    <img alt="" src=".github/assets/divider-light.svg" width="100%">
  </picture>
</p>

<a id="reference"></a>
## Reference

<details>
<summary><strong>Configuration (all CLI flags)</strong></summary>

```
--format=<stylish|json|github>  output format (default: stylish)
--game=<retail|classic>         classic has no secret values and exits 0 immediately
--patch=<12.0|12.1|12.1.5|12.1.7|auto>
                                patch surface the built-in rules check (default: 12.1.7);
                                an older value pins that rule set, auto reads the addon .toc
--strict                        raise SecretReturns findings from warning to error
--conditional=<off|warn|error>  conditionally secret APIs (default: off)
--secret-guard=<names>          extra is-secret wrapper functions, comma separated
--access-guard=<names>          extra can-access wrapper functions, comma separated
--disable=<ids>                 rule ids to silence, e.g. WSL010,WSL011
--max-warnings=<n>              exit 1 when warnings exceed n
--baseline=<path>               report only findings not recorded in this file
--write-baseline=<path>         record this run's findings to the file and exit 0
--snapshot=<path>               use a different API snapshot
--probe-matrix=<path>           ingest a WhyHidden /whh probe JSON snapshot to override/augment static API tables
--refresh                       rebuild the vendored API snapshot (the only networked command)
--refresh-ref=<ref>             branch or tag of the mirror to rebuild from (default: live)
--force                         let --refresh write an older client build than the vendored one
--rules                         print the rule table with its sources
--version                       the version, then the snapshot patch and build it runs against
```

</details>

<details>
<summary><strong>Where the data comes from (Blizzard API snapshot)</strong></summary>

`data/api-snapshot.json` is built from Blizzard's generated API documentation, mirrored at [Gethe/wow-ui-source](https://github.com/Gethe/wow-ui-source). The current snapshot is patch **12.1.7, build 71586**, rebuilt from that mirror's `12.1.7` tag, and carries **10,676 documented functions and 779 structures**: 21 with `SecretReturns = true`, 336 conditionally secret, and per-field `NeverSecret` markers on 20 structures. It also carries the widget markers the 12.1.5 rules read, `ChecksForbiddenAspects` and `IsProtectedFunction`, keyed by widget system because method names collide across widget types, and the preconditions Blizzard documents under `Predicates`, which is where WSL022 finds `TransliteratorAllowed`.

A snapshot refresh with no new rule in it still changes results, because WSL006 and WSL007 consult the snapshot before they fire. 1.7.0 shipped the first 12.1.5 PTR build, 69594, where every `C_Intl` function said `SecretArguments = "AllowedWhenUntainted"`. Build 69952 moved 25 of them to `AllowedWhenTainted`, so an addon that upper-cases a secret name was being failed for something the client allows. Run against the 1.7.0 snapshot, then the current one:

```
$ npx wow-secret-lint --strict --snapshot=./api-snapshot-1.7.0.json Adopter.lua
Adopter.lua:2:24  error  WSL006  secret value passed to math.clamp(), which is documented SecretArguments = "AllowedWhenUntainted" and addon code is always tainted: 'hp' derives from UnitHealth() (SecretReturns=true)
Adopter.lua:3:29  error  WSL006  secret value passed to C_Intl.ToUpper(), which is documented SecretArguments = "AllowedWhenUntainted" and addon code is always tainted: derives from UnitSpellTargetName() (SecretReturns=true)
Adopter.lua:4:22  error  WSL006  secret value passed to string.startswith(), which is documented SecretArguments = "AllowedWhenUntainted" and addon code is always tainted: derives from UnitSpellTargetName() (SecretReturns=true)
3 errors, 0 warnings

$ npx wow-secret-lint --strict Adopter.lua
Adopter.lua:2:24  error  WSL006  secret value passed to math.clamp(), which is documented SecretArguments = "AllowedWhenUntainted" and addon code is always tainted: 'hp' derives from UnitHealth() (SecretReturns=true)
Adopter.lua:4:22  error  WSL006  secret value passed to string.startswith(), which is documented SecretArguments = "AllowedWhenUntainted" and addon code is always tainted: derives from UnitSpellTargetName() (SecretReturns=true)
2 errors, 0 warnings
```

Not all of `C_Intl` moved. `C_Intl.CreateLocaleContext` still says `AllowedWhenUntainted`, so a secret passed to it is still WSL006. `C_LocaleContext` is gone as a namespace: its functions are now methods on the object `CreateLocaleContext` returns. Both files are in `test/fixtures/worked-example-intl/`.

The 12.1.5 refresh also picked up a new conditional marker with no code change needed: `table.count`, `table.getcountinfo` and `table.isempty` carry `SecretWhenLuaTableHasSecretKeys`, so `--conditional=warn` reports them like any other `SecretWhen*` API.

Every count on this page comes out of the snapshot itself:

```bash
node -p "const s=require('./data/api-snapshot.json'); [s.patch, s.build, s.functionCount, s.structureCount, s.secretReturnCount, s.conditionalCount, s.annotatedStructureCount].join(' ')"
12.1.7 71586 10676 779 21 336 20
```

It is parsed with `luaparse`, not regexed, so nested tables and multi-line entries cannot skew it. Rebuild it any time:

```bash
npx wow-secret-lint --refresh
```

The mirror tags a client build before it moves its `live` branch, which is how 12.1.5 was picked up here on the day it shipped:

```bash
npx wow-secret-lint --refresh --refresh-ref=12.1.5
```

It also moves a patch tag forward across PTR builds. `12.1.5` pointed at build 69594 on 2026-09-03 and at 69952 on 2026-09-22, which is how the `C_Intl` change arrived. So the weekly workflow in this repo rebuilds from the vendored snapshot's own patch tag first, then from `live`. It keeps a rebuild only when it is a later patch, or a later build of the same patch, and the API content differs; a new timestamp or mirror commit alone does not count. A pull request opens only when a rebuild was kept, and it opens even if the tests fail against the new snapshot, with the failure in its body, since that is the diff that most needs a look.

The snapshot records the patch and build it came from, read off the mirror's own commit message, and `--refresh` will not walk it backwards onto an older build without `--force`. Point it at a stale ref and it says so and leaves the file alone:

```
$ npx wow-secret-lint --refresh --refresh-ref=12.1.0
rebuilding API snapshot from Gethe/wow-ui-source@12.1.0 ...
wow-secret-lint: @12.1.0 is still 12.1.0 (build 69933), older than the vendored 12.1.5 (build 69952); left the snapshot alone. Pass --force to write it anyway.
```

The 12.1 aura and identity secrecy is deliberately **not** part of the snapshot: Blizzard's generated documentation carries no marker for it, only the patch notes describe it, so the WSL012/WSL013 API lists live in `src/rules.ts` with the source quoted, and `--patch` gates them. The 12.1.5 rules are the other way round. Blizzard does mark those in the generated docs, so WSL019 and WSL020 read their method lists out of the snapshot, WSL021 reads the six `IsProtectedFunction` cooldown methods out of it, and WSL022 reads the precondition off `C_Intl.Transliterate`; only the question of *which objects* carry the aspects lives in `src/rules.ts`. There is one snapshot, and `--snapshot`/`--refresh` behave the same under every patch.

</details>

<details>
<summary><strong>Limitations and non-goals</strong></summary>

- **Verified autofix is opt-in (`--fix` / `--fix-dry-run`) and strictly conservative.** Only high-confidence taint findings that clear under closed-loop re-analysis (and optional `wow-addon-sim` verification) are rewritten; architectural migrations such as `WSL008`, `WSL014`, and `WSL018` remain manual.
- **No runtime component and no in-game addon.** This is a build-time linter.
- **No Classic support.** Classic has no secret values, so `--game=classic` exits 0 immediately.
- **It cannot diagnose a taint-spread crash.** Some of the worst reports look like `attempt to perform arithmetic on local 'textHeight' (a secret number value, while execution tainted by 'YourAddon')` where every frame of the stack is a Blizzard file. Your addon tainted execution, and then Blizzard's code did the arithmetic. There is no forbidden operation in your Lua to point at, so this tool reports nothing. Running it over the real [aura-questor](https://github.com/lucascodev/aura-questor) source, which has exactly that open report, gives a clean run across 114 files. The regression fixture named after that issue reproduces the shape of the trace, not a finding in their code.
- **Cross-file taint is tracked across `.toc` files via 2-pass bounded-lattice summaries.** Top-level assignments to globals, `_G[...]`, and the addon private table (`local _, ns = ...` / `local ns = select(2, ...)`) propagate in `.toc` load order. Runtime fields written inside functions and exported addon helper functions propagate return taint, parameter-to-return flow, and unguarded parameter sink effects across `.toc` files. Dynamic dispatch (proxies or computed table keys) is still outside static tracking.
- **No LuaJIT or Lua 5.4 syntax.** Files are parsed as Lua 5.1. WoW accepts a semicolon after `break`, which stock 5.1 does not, so a file that fails on 5.1 gets one retry under the 5.2 grammar before it is reported as a parse error.
- **Method calls are resolved only for tracked widget and curve object types**, so WSL006 applies to plain and namespaced calls (`UnitHealth(...)`, `C_CVar.SetCVar(...)`) and to colon calls on tracked receivers such as `LuaColorCurveObject` and `LuaCurveObject` handles returned by `C_CurveUtil.CreateColorCurve()`/`C_CurveUtil.CreateCurve()`, plus widget systems carrying `secretArguments` in `api.widgets`, never to untracked `frame:SetText(...)` or arbitrary user tables. WSL017 and WSL019-WSL021 follow the same narrow tracking: a local counts as an AuraContainer/AuraButton only when it comes straight from `CreateFrame` with a literal type string or from an `initializeFrame` callback, an animation group carries the 12.1.5 aspects only from the `AddPandemic*Animation` call that registers it, and a cooldown is protected only where the file names Blizzard's frame, builds one from a secure template, or receives one through a metatable hook. Those types do follow the addon across files, in `.toc` load order: a widget or curve stored in a global, in `_G[...]`, or in the addon's private table (`local _, ns = ...` or `local ns = select(2, ...)`) is known to every file loaded after the one that created it, whatever local name each file gives that table. A widget passed through a function argument, returned from a function, or stored in any other table is still only known inside its own file, and a value dispatched through a proxy that takes the method name as a string is not tracked at all.
- **XML is followed for `<Script>`/`<Include>` and checked only for removed templates.** WSL014 reads `inherits` attributes in every `.xml` the `.toc` pulls in, so a declarative aura header is caught. Nothing else in the markup is analysed: widget scripts written inline in XML are not parsed as Lua.
- **`string.format` output is not tracked as secret.** The wiki names it as the sanctioned way to render a secret, and following it would flood every `SetText` call site. The trade is a known blind spot on `#string.format(...)`.
- A `.toc` listing a file that is not on disk warns and keeps going. A file that will not parse is reported and the run exits 2.

</details>

<details>
<summary><strong>Tests &amp; real-world regression fixtures (406 tests)</strong></summary>

```bash
npm test
```

406 tests. The suite covers every rule, the guard forms, the permitted-operations negative cases, the three reporters, the CLI surface, verified `--fix` / `--fix-dry-run` guard synthesis, boolean `C_CurveUtil` rewrites, and closed-loop rejection guardrails (`test/autofix.test.ts`), 2-pass `.toc` cross-file taint summaries (`test/toc-taint.test.ts`), `--probe-matrix` ingestion (`test/probe-matrix.test.ts`), one violating and one clean fixture per 12.1 and 12.1.5 rule (`test/fixtures/rules-121/`, `test/fixtures/rules-1215/`), the `C_Intl` worked example (`test/fixtures/worked-example-intl/`), the 12.1.7 `C_Intl` allowlist and `WSL024` GUID parsing specs (`test/patch1217.test.ts`, `test/fixtures/worked-example-1217/`), the refresh guard run against throwaway git repos, recorded baselines proving `--patch=12.0` reproduces the v1.2.0 output and `--patch=12.1` the v1.4.2 output byte for byte over the whole fixture corpus (`test/fixtures/patch/`), a six-file addon exercising widget typing across files in load order (`test/fixtures/cross-file/`), the `--baseline` round trip, and eight regression fixtures reconstructed from real shipped traces:

| Fixture | Issue |
| --- | --- |
| `kkthnxui-121-textheight-arithmetic` | [KkthnxUI#121](https://github.com/Kkthnx-Wow/KkthnxUI/issues/121) |
| `kkthnxui-119-map-icon-arithmetic` | [KkthnxUI#119](https://github.com/Kkthnx-Wow/KkthnxUI/issues/119) |
| `kkthnxui-118-secret-table-key` | [KkthnxUI#118](https://github.com/Kkthnx-Wow/KkthnxUI/issues/118) |
| `aura-questor-68-textheight-arithmetic` | [aura-questor#68](https://github.com/lucascodev/aura-questor/issues/68) |
| `betterfriendlist-133-missing-hassecretvalues-gate` | [BetterFriendlist#133](https://github.com/Hayato2846/BetterFriendlist/issues/133) |
| `premade-groups-filter-399-searchresult-index` | [premade-groups-filter#399](https://github.com/0xbs/premade-groups-filter/issues/399) |
| `btwloadouts-67-unguarded-cooldown-compare` | [BtWLoadouts#67](https://github.com/Breeni/BtWLoadouts/issues/67) |
| `combat-log-event-registration` | [Patch 12.0.0 API changes](https://warcraft.wiki.gg/wiki/Patch_12.0.0/API_changes) |

Each fixture reproduces the shape of the reported defect, not the exact runtime taint chain, and every one carries an `expected.json` pinning the rule id, line, severity and originating API. The header comment in each `input.lua` quotes the original trace.

</details>

<details>
<summary><strong>Contributing</strong></summary>

A false positive is a bug and worth an issue. Include the Lua, the rule id, and what the API actually returns. A rule that fires on correct code is worse than a rule that misses.

</details>

## License

MIT
