# macOS mic entitlement is `true`; its prompt text is written in postBuild

## Context
#435 set `com.apple.security.device.audio-input` to a description string so Electrobun would emit `NSMicrophoneUsageDescription`. Electrobun 1.18.1 also copies that string verbatim into the signed entitlements (`getEntitlementValue` renders `<string>`), and under the hardened runtime a non-boolean gate reads as not granted: every process in a pane got `granted: false` with no prompt (h0x91b/dev-3.0#2495). Verified with `codesign -d --entitlements` on the shipped bundle.

## Decision
The entitlement is `true` (`electrobun.config.ts`). With `true`, Electrobun writes a generic "This app requires access for audio input", so `MAC_USAGE_DESCRIPTIONS` holds the real text and `scripts/apply-mac-usage-descriptions.ts` writes it into Info.plist from the macOS `postBuild` hook (`scripts/package-native-host.ts`). postBuild runs before Electrobun's `codesignAppBundle`, so the signature covers the edited plist. The pure edit is `applyUsageDescriptions` in `src/bun/mac-usage-descriptions.ts`.

## Risks
If an Electrobun upgrade moves Info.plist generation after postBuild, or signs before it, the edit is lost or breaks the signature; the script fails loudly when the bundle or key is not where it expects. The `files.*` entitlements remain strings: harmless only because App Sandbox is off.

## Alternatives considered
`true` alone: simplest, but the TCC prompt shows generic text. Patching Electrobun's generator: impossible via `patches/`, the CLI is a downloaded compiled binary. Adding `com.apple.security.device.microphone` with the string: duplicate Info.plist keys and another string entitlement, the same smell as the bug.
