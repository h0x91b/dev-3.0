# Diagnose context from the committed projection

## Context

An agent deciding what to fold sees a provider total much larger than the entries it can directly edit. A board snapshot can also hide a short request inside a very large turn.

## Investigation

Pi can project both a system checkpoint and a summary from one compaction entry. It preserves original source messages after edits, and its projection precedes request-time injections.

## Decision

In `src/bun/harness/context-edit.ts`, `breakdown` counts every projected message once and attributes board text separately. The latest projected reply's provider usage stays independent of that estimate. Queued changes restrict candidates without reducing the committed count.

In `src/bun/harness/context-preview.ts`, excerpts use visible text, selected argument hints and credential screening. Only selected rows get previews, with a separate budget for finished turns so long tool results cannot crowd out the requests.

## Risks

A marker in quoted text can look like a board. Screening can miss an unlabelled credential or hide ordinary discussion of credentials. The provider can tokenize or transform content differently.

## Alternatives considered

Subtracting editable tokens from reported usage would assign unrelated costs and timing differences to fixed instructions. Rendering every call's JSON would expose arbitrary arguments and make the listing expensive to keep.
