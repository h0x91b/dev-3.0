# Publish a release only when every platform is ready

> Superseded in part on 2026-12-26 by `decisions/2026/12/26/canary-feed-before-its-release-page.md`: Canary now switches its feed before it refreshes the download page. All platforms or nothing, and the stable order, stand.

## Context

Every build job used to publish its own platform, manifest included, while the others were still building. A failure in one job left the rest live: updater clients on some platforms were offered a version that had no GitHub release and no Homebrew entry. The user decided on 2026-12-24 that both channels are all or nothing: a failed linux-arm64 blocks a stable release, and a Canary comes out for everybody from one commit or for nobody.

## Investigation

- 280 build jobs with readable logs: 10 had a non-zero electrobun exit and 7 of those shipped green. That half is fixed separately: a failed build now fails its job.
- linux-arm64 hung for 6 hours twice, because the job had no `timeout-minutes`. With a workflow-level concurrency group, a hung run also held every later Canary behind it.
- 37 successful Canary runs that built: median 25 minutes, longest 30.
- Clients discover a build only through `{channel}-{os}-{arch}-update.json` at the feed root and then download an archive whose name never changes. Neither S3 nor five manifests can be switched atomically.

## Decision

Build jobs only build. One job per channel (`release` in `release.yml`, `publish` in `canary-publish.yml`) needs all of them and runs `scripts/publish-release.ts`, the only thing that writes the bucket, the GitHub release or the tap. It first checks the whole set: every expected file and no other, one commit, one version, archives readable, and the build inside each update archive is the one its manifest promises.

Order for stable: archive under `v<version>/`, then `release.json` with every sha256, then the GitHub release as a draft that is published once complete, then the tap in one commit, then all update archives at the root, then all manifests. Canary: CLI archives, download page, root archives, manifests.

**Why a rerun is safe.** `release.json` is the point of no return. Before it exists nothing public points at the files, so a rerun may replace them. Once it exists, a rerun publishes the archived bytes even if every job was built again, because signed builds are never byte-identical. Every later step either finds its result already there or writes the same bytes. Canary has no record: the next tick rebuilds the commit and overwrites everything, archives before manifests.

**Never backwards.** A build older than what any platform serves is refused: an error on stable, a quiet skip on Canary.

**Canary keeps moving.** Only the `publish` job is serialized. A tick skips while an older run is less than 60 minutes old (twice the longest success); after that it overtakes the stuck run. Every build job has a time limit and the network retries stay. A `status` job on every tick writes to the run's own page which jobs failed and how many commits wait.

The rolling Canary page lost its `canary-assets.json` ledger: every row now comes from one run, and files the current build does not carry are deleted.

## Risks

- Between the first and the last manifest some platforms see the new version a few seconds before others. If the job dies there, the finished platforms keep a complete, working update and the rerun moves the rest.
- One broken platform stops a channel for everyone. That is the decision; the run's page says what failed, and nothing announces it elsewhere.
- A stable release published before this change has no `release.json`. Rerunning such a tag is refused.
- The Windows zip is no longer copied to the feed root. Nothing linked to it except a Canary run summary, which now links the Canary page.

## Alternatives considered

- **Publish the platforms that built, and mark the rest.** Recommended for Canary at first and rejected by the user: platforms would sit on different commits.
- **Versioned archive names, with the manifest pointing at them.** Closes the remaining window, but installed clients derive the archive name themselves and would never find it.
- **Cancel the older Canary run when a newer commit appears.** On a busy day every run would be cancelled before it finished.
- **Open a GitHub issue while Canary is frozen.** Built and removed: the user did not want a public issue.
- **Split the Windows proof by system.** GitHub's "Re-run failed jobs" already reruns only the failed leg, so the split buys nothing.
