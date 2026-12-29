# A Canary file arrives beside the old one and then takes its name

## Context

On 2026-12-29 a user clicked the Windows zip on the Canary page and got 404. `gh release upload --clobber` deletes the old file and only then uploads the new one, and the page's text had already been switched to the new build. In run 52555504627 the 242 MB zip took 125.5 s, so its link was dead from 16:09:28 to 16:11:33 UTC. Every file has such a gap on every Canary: 5 to 30 s normally, 118 s for a macOS DMG half an hour earlier, longer when an upload hangs.

## Decision

`scripts/publish-canary-release.ts` uploads every file as `incoming-<name>` first. When all of them are there it moves the tag, edits the text, and for each file deletes the old one and renames the new one through GitHub's release asset API (`PATCH .../releases/assets/{id}` with `name`). A link is gone only between these two small calls. If an upload fails, the page keeps the whole previous build and its text, not a mix of two.

Stable releases are not affected: their files are attached to a draft.

The same change makes the Windows launch proof delete whatever the launched app wrote into its own folder, because that folder becomes the zip. v1.69.1 carried `bin/app.log` with the runner's paths. It compares with the packaged file list and names no file, so a new kind of leftover is caught too.

## Risks

- While a Canary is being published, the page also lists `incoming-` files for a few minutes. A failed run leaves them until the job is run again or the next Canary comes out.
- A job stopped exactly between delete and rename leaves one file missing until the job is run again.
- The rename call was tested against a stand-in, not against GitHub. The first Canary after the merge is its first real run.

## Alternatives considered

- **Publish a new release and delete the old one.** One switch for all files, but every Canary would notify everybody who watches the repository's releases.
- **Link the text to the S3 bucket.** Its files are replaced without a gap, but the page's own file list would still answer 404.
