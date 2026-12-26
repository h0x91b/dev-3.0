# The Canary feed is switched before its release page

## Context

On 2026-12-26 Canary run 51970055682 had every platform built, then hung for 22 minutes copying files to the rolling GitHub release page: one 170 MB file took 10m55s, the next never finished. The feed was last in line, so nobody got the update. No `gh` or `aws` call had a time limit, and the retry only reacted to an error message, which a hung upload never prints.

## Decision

**Time limits** (`scripts/limited-command.ts`). Every upload is its own command and gets one second per megabyte, at least 60 s; normal speed is 10-20 MB/s. When time is up that one process is killed and the upload is repeated, 4 attempts in all with 1, 2, 4 and 4 times the limit, so a slow but living upload gets through; each is logged with file, size and time. Other calls to GitHub, S3 and the tap start at 60 s, and reading back an archived stable file at 5 minutes. `gh release upload --clobber` deletes the old asset first, so after a kill the asset may be gone, half-made or finished a moment late, and GitHub may answer 404 or 422: once an upload has hung, any failure is retried. Creating a release is never repeated after a hang, because two drafts can share one tag; the rerun looks for it first.

**Canary order:** CLI archives, all update archives, all manifests, then the page. A failed page still turns the job red, because the next tick sees a current feed and will not repair it. `gh run rerun --job <publish job>` finishes the page from the kept artifacts, without a build; the run's own page prints that command. The next Canary also replaces the whole page.

**The `canary` tag is moved only when it stands elsewhere, and a refused move is a warning.** Run 51976047740 repeated a commit whose tag an earlier, cancelled run had already moved, and GitHub answered 403 to that no-op. Workflow files changed on `main` in the meantime are not enough to explain it: of 201 moves in December, three others went through with such a difference (one with all 12 files), but none of those was a no-op. The exact rule is unknown. A stale tag costs only the page's source link until the next Canary.

**Stable order is unchanged:** archive, release page, tap, feed. The page and Homebrew are how people install a stable version, and clients must not be offered one that has no public release. A stable release that stops half-way is finished by "Re-run failed jobs" with its archived bytes.

## Risks

- A failed or cancelled page leaves an older or mixed Canary page until the job is run again or the next Canary comes out. On Windows people update Canary from that page.
- Below 0.25 MB/s an upload that would have ended is stopped. For Canary that costs only the page; for stable it costs a rerun of one job.
- The largest file (240 MB) can use 46 minutes before it is given up, so the publish jobs got 55 minutes for Canary and 60 for stable. Several bad files can still add up to more. The job is then stopped, which is safe at any point.
- Canary publishes run one at a time, so a page that uses all its attempts also holds back the next Canary, for up to 55 minutes.

## Alternatives considered

- **Only time limits, page still first.** A bad hour at GitHub would still hold the update back.
- **Page uploads in parallel.** Shorter, but the feed still waits for GitHub, and one stuck file is as stuck as before. Not needed once nothing waits for the page.
- **Page failure as a warning, page still first.** The feed goes out, but only after every attempt has run out.
- **Feed first for stable too.** Clients would be offered a version without a release page or Homebrew entry.
- **The next tick reuses the artifacts of a failed run by itself.** Needs a search for the right run and a check of what it built; the rerun command does the same by hand.
