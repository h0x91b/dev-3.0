# Ready update is keyed by build hash

## Context

The updater remembered the downloaded update by version string and compared it with `isNewerVersion`, which reads major.minor.patch only. Every canary build reports the last release's version plus a `+canary.<sha>` suffix, so a newer canary looked "already downloaded" and was never pre-downloaded. The Update click then downloaded the full bundle with no feedback.

## Decision

`src/bun/updater.ts` stores the ready build as `{ hash, version, remindedAt }` and `isUpdateAlreadyReady(hash)` matches the manifest hash only. A newer build that replaces a ready one is pre-downloaded in the background and announced silently (`updateAvailable.silent`): it inherits the old `remindedAt`, and only the existing 4-hour reminder may re-open the restart prompt. That announce decision lives in `shouldAnnounceDownload`. A failed download keeps the previous ready metadata and reminder timing (hash, version, `remindedAt`). That guard may be stale, because Electrobun's cleanup can delete the old tar; it is harmless, since `applyUpdate()` always re-downloads the manifest's current build, so the worst case is a download at click time. Download progress comes from Electrobun's status feed (`attachUpdaterStatusFeed`): percents below 100 are forwarded, and the download ends on `download-complete`, not on 100%, because streaming progress reaches 100 before decompression finishes.

## Risks

- A silent swap leaves the visible version in the chip changing without a prompt; the user only learns of it from the chip or the next reminder.

## Alternatives considered

- Compare the full version string including the canary suffix: breaks on manifests that omit it and ties identity to a display string.
- Announce every replacement: re-opens the restart countdown every 30 minutes on a busy canary channel, which the reminder cadence was built to prevent.
- End the progress indicator at 100%: hides the decompression step and clears the indicator while the apply is still working.
