# A finished test file takes no mocks

## Context

All tests of `github-reader.test.ts` failed in CI now and then with "GitHub CLI (gh) is not installed": none of its `vi.mock` calls had worked.

## Investigation

Vitest 4.1.6 keeps the queued `vi.mock` calls in `BareModuleMocker.pendingIds`, a static list, so one per worker process. Every module fetch resolves the whole list into the registry of the file that fetches. Our vm pools run many files in one worker, and nothing stops a finished file's `void import(...)`. Its late fetch takes the mocks the next file has just queued, and that file then loads the real modules.

A probe caught `rehydrate.test.ts` taking `which`, `logger` and `spawn` from `github-reader.test.ts`; its code starts large imports it never waits for. With both files in one worker and a 30 ms delay the failure came 5 times of 5, with this change 0 of 5. In the two CI runs `rehydrate` finished right before `github-reader` failed; that they share this cause is inferred from it.

## Decision

`test-realm-guard.ts` replaces `resolveMocks` on a file's mocker with a no-op when the file ends. Late imports go on, but leave the queue alone. The guard of the next file removes the no-op, since with one worker the files share the mocker.

## Risks

It relies on Vitest internals (`__vitest_mocker__`, `resolveMocks`). If an update renames them, the guard does nothing and the rare failure returns. Look at `pendingIds` on every Vitest update.

## Alternatives considered

- **Mock the late imports in `rehydrate.test.ts`.** Fixes one culprit; at least three more files import late.
- **Patch Vitest to keep a queue per mocker.** Cleaner, but a patch to carry through every update.
- **Delete the failing tests.** They guard which GitHub account creates and merges a PR.
