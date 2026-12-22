# Feature discovery: tips and `ask-dev3`

## Tips are earned

The "Did you know?" registry surfaces **non-obvious capabilities the user would otherwise never find**. It is not a changelog. Default for any change, most user-facing features included: **zero tips**. Bug fixes and refactors: never. Each weak tip teaches users to ignore all of them.

Add one only if **all three** hold:

1. **Hidden value.** Normal use of the UI would not reveal it: a shortcut, a hover, drag or right-click behaviour, CLI power, a non-obvious workflow. If a visible button, badge or toggle explains itself, a tip is spam.
2. **Honest score ≥ 3** on the rubric that lives on the `TipScore` type in `src/mainview/tips/registry.ts` (keep it there). A 1 or 2 means no tip; the rare exception is an invisible automatic behaviour that saves real pain, which may ship at 2.
3. **Not already covered.** Check `BUILTIN_TIPS` first. If the feature or its cluster (stats, mobile gestures, remote access, diff review) already has 2-3 tips, reword one of them instead.

**Count:** 0 by default, 1 if the gate passes, 2 only for a flagship (score 5). Ship tips with the feature. **Never for:** self-describing UI, visible states (spinners, glows, badges), settings toggles that restate their label, expected behaviour, anything met on the happy path.

**Writing one:**

- Append it to `BUILTIN_TIPS` in `src/mainview/tips/builtins.ts` (registration order is rotation order within a tier). Rotation, cool-down and snooze stay in `src/mainview/tips/rotation.ts`.
- Ids are `builtin:tip.<key>`. Persisted state remembers `<key>`, so **never rename one**.
- Strings: `tip.<camelKey>.title` and `tip.<camelKey>.body` in every locale. Title 3-6 words; body one sentence, about 120 characters at most, telling the user *what to do*.
- Regenerate the pin: `bunx vitest run --config vitest.config.ts src/mainview/tips -u`.
- A tip that supersedes or overlaps an older one deletes or merges it in the same commit, in every locale.

## `ask-dev3`

`ask-dev3` is the feature router that teaches users how things are done in dev3. Its text is `ASK_DEV3_SKILL_CONTENT` in `src/bun/agent-skills.ts`, installed into every agent's skill directory at startup. It is a **curated map, not a changelog**.

**Consider updating it in the same commit** when a feature changes user-facing behaviour or a non-obvious workflow: a new flow, a renamed or moved surface that a user story mentions, a changed default. Skip internal refactors, bug fixes and self-explaining UI. When in doubt leave it: the user curates additions.
