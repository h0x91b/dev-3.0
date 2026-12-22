# Shared user profile

Status: design interview in progress. Only the rows under "Decision" are settled; the app does not use a profile yet.

## Context

Every agent starts without knowing the person, so it explains what they already know or assumes terms they do not. The
prototype in `src/bun/prototypes/user-profile/` shows two synthetic agents sharing one local profile.

## Decision

| Question | Settled | Why |
|---|---|---|
| Which problem comes first | Explanations at the wrong level. The knowledge level by topic is the core record | It changes slowly, helps every agent, and re-asks show whether it works |
| When other agents start using a record | At once, without confirmation. The adapted answer shows what changed and why, with an undo | Almost no effort for the person, so the profile fills itself. Visibility and undo replace approval |

## Risks

- A wrong or injected record can shape other chats before the person notices it. Accepted by the user on 2026-12-22 over
  the recommended confirmation step; it makes the visible undo a safety control, not a convenience.
- The prototype still implements the confirmation step and differs from this decision.
- A wrong level hides something the person needed. Warnings and the recommendation therefore never depend on the profile
  (`composeAnswer` in the prototype).
- The benefit is unproven: the prototype adapts a fixed answer by hand-written rules, with no model.

## Alternatives considered

- **Faster decisions first:** part of that comes from a good neutral answer, without any profile.
- **Repeated format requests first:** close to what a global instructions file already does.
- **Re-entry after days away first:** needs memory of tasks, not of the person.
- **Confirm every record first (recommended, not chosen):** nothing spreads unseen, but the person has to visit a queue or
  the profile stays empty.
- **Activate after several agreeing tasks:** filters random mistakes, not one hostile text read by several tasks.
- **Only the person writes records:** safest, but the profile never learns.
