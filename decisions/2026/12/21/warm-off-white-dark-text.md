# Warm off-white dark text on the original navy

## Context

Long answers in the dark theme glared: near-white `#EFF4FC` on `#060916` is 18:1, and its cool blue cast reads icy. Two broader candidates were tried and rejected: a warm charcoal surface felt like a different product, and a lifted navy with 10.2:1 text changed ~92% of the chat's pixels. Old tutorial screenshots had to keep looking like the same app.

## Investigation

Original and five variants were compared as real renderer screenshots of one board and one long Russian reply (2560×1440, same layout and scroll). The user chose variant 4: only the text ladder changes, warmed slightly (oklch hue ~85), while surfaces, gradients, column tints, accents and borders stay byte-identical. It moved 0.5% of the board's pixels and 1.7% of the chat's.

## Decision

- `src/mainview/index.css`, dark block: text `215 212 206 / 193 189 183 / 172 167 159 / 149 144 135` (13.4 / 10.6 / 8.3 / 6.3:1 on base). Muted keeps the original luminance and only loses its blue cast.
- `contrast-check.test.ts`: dark text steps by WCAG. Primary keeps APCA Lc ≥ 75 on the card. Primary and secondary must clear 7:1, and tertiary 4.5:1, on every dark surface including overlay-hover. The ladder must stay strictly ordered. Light keeps its APCA floors.
- The board-cleanup role band reads a new `--role-neutral`. In dark that is the original bright ink, because a /30 band of the softened primary is Lc 14.5 against the sidebar row. In light it is `var(--text-primary)`, so light renders unchanged.

## Risks

Secondary and tertiary sit below the APCA body and label floors (Lc 66 and 55), so the guarantee is WCAG only. Overlay-hover is the tightest surface, with secondary at 7.06:1. Accent and syntax tokens are untouched, so the existing `text-accent/70` meta text and accent-on-tinted-overlay gaps remain as before.

## Alternatives considered

- Warm charcoal surfaces at 10.2:1: rejected as a different theme.
- Lifted navy at 10.25:1 with a separate accent-ink token: rejected for changing nearly the whole chat surface.
- Prose-only softening: left the board's icy white untouched, which the user did not pick.
- A neutral grey ladder (variant 3): offered side by side; the user chose the warm one.
