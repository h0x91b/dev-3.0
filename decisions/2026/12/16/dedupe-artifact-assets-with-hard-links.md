# Share unchanged artifact assets across versions with hard links

## Context

Every `dev3 show-artifact` / `dev3 live publish` copies every asset into a fresh
`shared-artifacts/<uuid>/` dir (`decisions/2026/08/22/artifact-versions-in-the-record-not-the-directory.md`).
Reports with heavy media, re-published a dozen times, stored the same clips a dozen
times. The ask was to store an unchanged large asset once per artifact, while keeping the
`~/.dev3.0` on-disk invariants: no renames, no destructive migration, and older app
versions must still read every artifact.

## Investigation

- Bun's `copyFile` already clones on APFS (`src/bun/shared-media-delete.ts`, measured in
  `decisions/2026/11/12/prune-large-shared-media.md`). So on macOS a version copied from the
  same untouched worktree file already shares blocks with it. The real waste is on Linux
  ext4 and Windows NTFS (plain copies), and on macOS whenever a pipeline rewrites a
  byte-identical file (a re-render, a fresh `cp`), which gives the source new blocks.
- Every reader requires an asset's `storedPath` to sit inside its own artifact dir
  (`assertStoredArtifactRecord`, and the same check in older versions), and the
  open-in-browser path relies on files physically sitting at their relative paths. A
  content store outside the dir (`shared-artifacts/blobs/<sha256>`) breaks both for every
  older app version.

## Decision

`saveSharedArtifact` (`src/bun/shared-artifacts.ts`) takes `reuseFrom(groupKey)` and, for an
asset of at least 1 MB (`ARTIFACT_ASSET_REUSE_MIN_BYTES`), looks for an earlier stored copy
with the same size and SHA-256 (`identicalStoredAsset`). On a match it `linkSync`s that copy to
the new path inside the new dir, then touches the inode's mtime; on any failure it copies.
Candidates come from the same artifact's retained versions, newest first (`ui.show-artifact`),
or from the current live page (`live.publish`), and at most three distinct inodes are hashed
per asset, streamed in 1 MB chunks, to bound the synchronous cost of a miss. A candidate
qualifies only after symlinks are resolved and only if it sits in `<root>/shared-artifacts/<uuid>/`
of this project's own home or in-project store (`ownArtifactStoreFile`). A folder that merely
has that name, such as one inside a task worktree, never qualifies. The record format and the
directory layout are unchanged, so older versions see ordinary files. The CLI prints how many files were reused.

## Risks

- **One inode, several names.** Nothing writes into a stored asset after the publish. If
  something ever does, it changes every version that shares the file.
- **Doctor numbers.** `dev3 doctor --worktrees` adds up file sizes per path, so shared files
  count once per version (APFS clones already skew it the same way), and pruning one name
  frees nothing while another remains. The media prune used to hold only an open task's
  newest artifact dir. With shared files, pruning an older version freed nothing and broke
  that version, so `openTaskHolds` (`src/cli/commands/doctor-media.ts`) now also holds every
  retained version and the live page.
- **Age.** The mtime touch makes an older version's copy look as new as the newest one. That
  can only delay a cleanup by age, never bring one forward.

## Alternatives considered

- **Content-addressed blob store plus a pointer in the record.** Rejected: older versions
  would refuse the paths or show missing assets. It also needs reference counting before
  anything can be deleted.
- **Symlinks.** Rejected: deleting the earlier version breaks the newer one, and the
  file-link scope refuses links that escape the dir.
- **Linking to the author's source file.** Rejected: an edit in the worktree would rewrite
  a stored version, and the source is often on another volume.
- **Doing nothing because of APFS clones.** Rejected: it only covers macOS with untouched
  sources.
