# Renderer tests load only the English dictionary unless a file asks for all four

## Context

After the fast/CI-only split (`fast-local-test-tier.md`), the renderer suite was the critical
path of `bun run test`, and about half of its worker time was fixed per-file cost. On the vm
pool every file re-evaluates its module graph. `test-setup.ts` imports `toast.tsx`, which pulls
`i18n/context` → `dictionaries.ts` → all four locale barrels: ~2.2 MB of strings in ~100 modules.

## Investigation

An import breakdown over 84 renderer files (vitest `diagnostic().importDurations`) showed that
chain at ~104 ms of the ~155 ms each file spends in setup. Most files only ever render English.
Paired runs of the whole fast-tier renderer suite (598 files, 4 workers, alternated A/B/A/B on
a shared box at load 40-65): all four dictionaries 114 s / 179 s wall and 297 s / 322 s CPU,
English only 88 s / 113 s wall and 229 s / 244 s CPU. That is about 23% less CPU.

## Decision

`test-setup.ts` mocks `i18n/dictionaries`. The real English dictionary stays; every other locale
is a getter that throws, naming the fix (`englishOnlyDictionaries`, `i18n/test-dictionaries.ts`).
A file that renders or checks another locale starts with `// dev3-test: real-locales`, and the
mock factory, reading that file's source through `expect.getState().testPath`, hands it the real
module. Twelve files carry it today (help, tour, settings registry, missing-key, task-header
layout, harness slots and others). `i18n/__tests__/test-dictionaries.test.ts` pins the wiring.
Production code is untouched.

## Risks

- A test that reads another locale and swallows the error (the command registry drops a command
  whose title throws) fails with an indirect symptom, not the message. Both such files were found
  by running the whole renderer suite once; the pragma is the fix.
- A new all-locales check written without the pragma fails loudly on its first run, which is
  the intent, but costs its author one round trip.

## Alternatives considered

- **Lazy-load non-English locales in production.** Rejected: locale switching and startup in a
  saved non-English locale would turn asynchronous, a product change made for test speed.
- **A Vite alias to an English-only module.** Rejected: it would also feed the all-locales
  checks English, so they would pass on nothing.
- **Moving toast state out of `toast.tsx` so setup skips i18n.** Most component tests render
  through `useT` anyway, so they would load the four dictionaries regardless.
