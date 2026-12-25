# Conversation search reads each conversation once, and stops after 5 s

## Context

`dev3 conversations search` took 33 s with warm file caches and did not finish in 115 s on a loaded machine, on a project of about 3,450 tasks. It decoded and JSON-parsed 27.8 GB per query.

## Investigation

- 21 of the 26.2 GB of Claude transcripts were the same files again: agent account directories symlink `projects` to one shared store, and each account was read separately. This also counted every hit several times.
- Most of the rest already has a dump beside it (`<task>/conversations/*.json`). Compared on 250 transcripts, their dumps held all 11,996 messages the search reads; only tool output is cut, which search ignores.
- What is left is about 2 GB, which reads and matches in one to a few seconds.

## Decision

- Claude stores are listed once per real directory (`claudeProjectRoots`).
- A dump is read in place of the transcript its `sourcePath` names, unless the transcript is newer than the dump. Results still name the full transcript.
- A file whose raw text has no query token is never parsed. Its length is therefore unknown, so the BM25 average length is taken over matching documents.
- Titles, overviews, notes and history are always searched for every task. Transcripts are read newest first for 5 s; the output says how many were left out, and `--full` reads them all. The budget is checked between tasks, so one huge transcript can overrun it.

## Alternatives considered

- A derived index: not needed at these sizes, and it brings invalidation, a size bound and a second copy of private text on disk.
- ripgrep as the reader: an extra binary that an in-app update may not have, for a step that is no longer the bottleneck.
