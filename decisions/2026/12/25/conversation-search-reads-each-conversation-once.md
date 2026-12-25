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

- Words of any script are searched (Unicode letters, marks and digits, case folded, composed or decomposed). The raw match also looks for the `\uXXXX` form, which an ASCII-only JSON writer uses; none of 1,632 local transcripts had Cyrillic in it. Chinese, Japanese, Thai and similar have no spaces between words, so there a token matches anywhere.
- Line-based transcripts are read in 8 MB pieces of whole lines, which cut peak memory from about 2.7 to 1.5 GB. Gemini chats and dumps are one JSON document each and are read whole.
- Matching is by whole word. A Cyrillic word of five or more letters also matches its other forms: its ending is cut, and what follows the stem must be a known ending, so «поиск» finds «поиска» but not «поисковик». Another form counts half, so at equal frequency the form in the query ranks first. `ё` and `е` are one letter. A short list of endings was preferred over a stemmer dependency; it misses forms whose stem changes («день», «дня»).

## Alternatives considered

- A derived index: not needed at these sizes, and it brings invalidation, a size bound and a second copy of private text on disk.
- ripgrep as the reader: an extra binary that an in-app update may not have, for a step that is no longer the bottleneck.
