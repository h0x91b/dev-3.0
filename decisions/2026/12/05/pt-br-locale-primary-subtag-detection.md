# Brazilian Portuguese ships as `pt-BR`, detected by primary subtag

## Context

Every locale so far had a bare language code (`en`, `ru`, `es`), and `detectLocale()` in `src/mainview/i18n/context.tsx` matched the browser's primary subtag against those codes verbatim. Portuguese is the first locale whose text is written for one region: Brazilian and European Portuguese differ in vocabulary and forms of address.

## Decision

The locale code is `pt-BR` (`src/mainview/i18n/types.ts`), so `<html lang>` and `Intl.PluralRules` see the region the text was written for. `detectLocale()` now compares primary subtags on both sides (`primarySubtag()`), so `pt`, `pt-BR` and `pt-PT` all land on it. `resolveInitialLocale()` validates a stored choice against `ALL_LOCALES` instead of a hand-written list, so the next locale needs no edit there.

## Risks

A `pt-PT` system gets Brazilian text. That beats the alternative, English, and the user can still pick another language. CLDR puts both 0 and 1 in Portuguese's `one` category, so a `_one` string like `"{count} tarefa"` also renders for 0. That is CLDR's rule, not a bug in our lookup.

## Alternatives considered

- **Code `pt`**: detection would have needed no change, but `lang="pt"` would claim generic Portuguese for text that is Brazilian.
- **An alias table (`pt` → `pt-BR`)**: one more registry to keep in step with `ALL_LOCALES`, for the same result as comparing primary subtags.
