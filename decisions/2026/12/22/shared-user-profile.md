# Shared user profile

Status: design interview in progress. Only the rows under "Decision" are settled; the app does not use a profile yet.

## Context

Every agent starts without knowing the person, so it explains what they already know or assumes terms they do not. The
prototype in `src/bun/prototypes/user-profile/` shows two synthetic agents sharing one local profile.

## Decision

| Question | Settled | Why |
|---|---|---|
| Which problem comes first | Explanations at the wrong level. The knowledge level by topic is the core record | It changes slowly, helps every agent, and re-asks show whether it works |

## Risks

- A wrong level hides something the person needed. Warnings and the recommendation therefore never depend on the profile
  (`composeAnswer` in the prototype).
- The benefit is unproven: the prototype adapts a fixed answer by hand-written rules, with no model.

## Alternatives considered

- **Faster decisions first:** part of that comes from a good neutral answer, without any profile.
- **Repeated format requests first:** close to what a global instructions file already does.
- **Re-entry after days away first:** needs memory of tasks, not of the person.
