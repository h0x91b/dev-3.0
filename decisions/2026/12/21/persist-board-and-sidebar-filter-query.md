# Board and Active Tasks filter queries persist across reloads

## Context
`decisions/2026/10/28/board-filters-in-memory-per-board.md` and `decisions/2026/11/17/board-visibility-switch-replaces-status-persistence.md` kept the filter query in memory, so a reload or restart (desktop or the remote browser) reset every board and the Active Tasks sidebar. The owner, through the board coordinator, asked for the filters to survive, provided a restored filter can never hide tasks silently.

## Decision
`useRememberedFilter` (`src/mainview/hooks/useRememberedFilter.ts`) keeps its in-memory `Map` and now writes each key through to localStorage as `dev3-filter:<key>` = `{"v":1,"q":"…"}`: `board:<projectId>`, `board:space-<spaceId>` (per board) and `active-tasks` (one global sidebar filter, like its scope and show-hidden prefs). Clearing the query removes the entry; `rememberFilter()` presets persist too. On restore, an unparsable, wrong-version, non-string or over-1000-character value is dropped and the surface opens unfiltered; known facet keys with values they reject (`is:retired`) are pruned at once (`pruneStaleFacetTokens` in `utils/taskSearch.ts`), and `label:`/`space:` tokens naming nothing that exists are pruned once the surface's labels (and spaces, for the sidebar) have loaded, then saved. Only the query is new state: Active | All visibility, sidebar scope and show-hidden already persisted. The applied named view stays session memory, so after a reload the query is back without claiming a saved view.

## Risks
A restored filter can hide cards on launch; the search box shows the query, the funnel badge counts its tokens, and the × / Esc clears it. Free text, `agent:`, `epic:` and `children:` tokens naming something gone are kept and can match nothing; they stay visible in the search box. Entries for deleted projects stay in localStorage (a few bytes each). localStorage is per browser, so the desktop app and a remote browser each remember their own filters.

## Alternatives considered
Adding `query` to `board-filters.json`: shared across desktop and remote, but an async read races with typing and jump presets, older app versions rewrite the file without the field, and the sidebar has no such file. One localStorage map for every key: a single corrupted value would wipe every filter. Pruning every data-dependent token on restore: agents and epics load late, so a premature prune would delete valid tokens.
