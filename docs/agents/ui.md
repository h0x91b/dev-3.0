# UI guide

Read before changing anything visible. `DESIGN.md` is the design system; `docs/ux/PRODUCT_UX_BIBLE.md` with `docs/ux/ux-architecture.yaml` says where features live and which surface owns which action.

## Which skill, and when

`ux-principal` decides **where a thing goes, before it exists**. The `better-*` family judges **how it is built**. Pick by what the change does, not by its size.

| Your change | Skill | Why |
|---|---|---|
| Adds a **destination, surface or action**: a screen, panel, drawer, inspector, button, menu item, modal, a nav change, anything that pushes a complexity budget | `ux-principal` first, always (`.claude/skills/ux-principal/SKILL.md`) | It owns placement, action classification, navigation rules and budgets. Controls added ad hoc are how toolbar creep, the project's top UX anti-pattern, happens |
| Changes **how an existing control looks or feels**: radius, shadow, spacing, motion, icon, copy, colour, type, focus ring, ARIA | the owner: `better-ui`, `better-layout`, `better-writing`, `better-typography`, `better-colors` or `better-accessibility` | They are the craft authority. Reading the whole manifest to restyle a badge buys nothing |
| A whole screen or flow, before a PR | `better-interface` | One review pass over all six craft domains |

The `better-*` skills are installed per user, not in this repo. If one is missing, use bible §9a, `DESIGN.md` and the rulings below, and say the skill was not available.

If the manifest is stale or missing, regenerate it with `ux-create-manifest`. Keep `docs/ux/` updated whenever surfaces or the action taxonomy change; CI warns when the folder passes its size budget (`scripts/pr-test-report.ts`); compact it then. **Screenshot the zone before you plan it**: driving the current UI beats memory.

## Where dev3 overrides the `better-*` skills

Settled; a `better-*` pass must not re-open them. Reasoning: `decisions/2026/08/21/split-ux-principal-from-the-better-skills.md`.

| Subject | Ruling |
|---|---|
| Borders vs shadows | **`better-ui` wins.** A border that only fakes depth becomes a layered transparent `box-shadow`. Borders that carry structure or state stay: dividers, layout separators, selection, focus, status-colour identity borders |
| Looping hover animation on the `tmx-` / `gtx-` / `hdr-` / `th-` icon families | **dev3 wins, deliberately.** The loop is the personality of those surfaces and runs only while the cursor rests on one icon. Do not file it as a finding |
| Controls from the dev3 UI kit (`.dev3-ui` subtrees: the harness conversation and its sign-in dialog) | **The Artifact kit wins, deliberately.** They keep the hover lift and border-plus-shadow depth, so the app and artifacts share one implementation (`decisions/2026/12/17/shared-artifact-ui-kit.md`) |
| Motion primitives (press feedback, icon transitions, entrances) | **`better-ui` wins.** Use its exact values: `scale(0.96)` on press; icon cross-fade `scale 0.25→1`, `opacity 0→1`, `blur 4px→0`; `cubic-bezier(0.2, 0, 0, 1)`. There is no motion library, so take its CSS path; do not add `framer-motion` |

## No native dialogs, ever

The app also runs as a headless server for a browser, where anything that needs the native shell silently breaks. Do not add blocking native dialogs; prefer replacing existing ones.

| Forbidden | Why |
|---|---|
| `Utils.showMessageBox` | runs only in the desktop process; the browser transport cannot render it |
| `Utils.openFileDialog` | replaced by `src/mainview/components/FolderPickerModal.tsx`, `src/mainview/folder-picker.ts` and the `listDirectory` RPC |
| `window.alert()`, `window.confirm()`, `window.prompt()` | blocking and unthemeable, even though they work in a tab |

Use instead, identical on desktop and in the browser:

- Confirmation: `confirm({ title, message, danger? }) => Promise<boolean>` from `src/mainview/confirm.tsx`; one host is mounted in `App.tsx`.
- Error, info, success: `toast.error()` / `info()` / `success()` from `src/mainview/toast.tsx`. News the user did not just ask for (a push, an agent, a watcher), errors included, passes `background: true`, so it waits while a popup is open. A new popup holds it by itself when it closes through `useEscapeKey`/`useOverlayLayer` or has a dialog/menu role; a full-area viewer marks its root with `data-holds-toasts`.
- Anything richer: a React modal, like the existing `*Modal.tsx` components.

OS chrome that is not a dialog is allowed: `Utils.showNotification` and the macOS menu bar (`src/shared/application-menu.ts`) are absent in browser mode. A *dialog* triggered from a menu action goes to the renderer as a push message and renders in React.

## Design tokens

Colours are CSS custom properties in `src/mainview/index.css`, mapped in `tailwind.config.js`. Themes: `dark` (default) and `light` (`[data-theme="light"]` on `<html>`).

| Token class | Purpose |
|---|---|
| `bg-base`, `bg-raised`, `bg-elevated`, `bg-overlay` | surface levels: page → panel → card → popup |
| `bg-raised-hover`, `bg-elevated-hover`, `bg-overlay-hover` | hover for the matching surface; rows inside popups and menus use `overlay-hover` |
| `text-fg`, `text-fg-2`, `text-fg-3`, `text-fg-muted` | text, primary → muted |
| `border-edge`, `border-edge-active` | borders, default and hover |
| `bg-accent`, `bg-accent-hover`, `text-accent`, `hover:text-accent-emphasis` | accent; `-hover` for fills, `-emphasis` for text and icon hover |
| `text-danger`, `bg-danger` | destructive actions |

All take opacity modifiers (`bg-accent/20`). A new colour is a CSS variable in **both** themes plus a Tailwind mapping, never an inline arbitrary value. `STATUS_COLORS` (`src/shared/types/task-status.ts`) stays hex: semantic status colours used in inline styles, not theme chrome.

## Keyboard shortcuts

`src/mainview/keymap.ts` is the single source of truth for app-level shortcuts. Adding or changing one (a `useGlobalShortcut` binding, a task-switcher key, a native-menu accelerator users rely on) updates its entry in the same commit, together with the table in `docs/keyboard-shortcuts.md`. The registry feeds the in-app overlay (`KeyboardShortcutsModal`), that page and the website, so an unregistered shortcut is invisible everywhere.

It **documents**, it does not dispatch: do not refactor the `App.tsx` handler chain to read from it. `src/mainview/__tests__/keymap.test.ts` checks basic validity only; keeping it in step with the handlers is on you. Terminal `⌃B` bindings are not app-level: they live in `src/bun/tmux/config.ts` and show on the overlay's Terminal tab.

## Browser QA

**UI video:** Record in real time with a hardware encoder at no more than twice the final clip’s width and height. Never assemble video from screenshots. Get the user’s approval before a longer or heavier capture.

A green suite does not verify a visual surface: layout shift, overflow at one viewport, console errors and wrong states all pass tests. Drive the running UI, look at a screenshot, read the console. Small UI changes slip through the most, so size is no reason to skip. The only exceptions: no visual surface at all, or the UI genuinely cannot be brought up. Recipe: `.claude/skills/debug-ui/SKILL.md`.

This covers dev-3.0's own UI, the artifact shell included (`src/assets/artifact-template/app.css`, `src/assets/artifact-template/app.js`). A report only published as a dev3 HTML artifact follows "Before you publish" in `src/assets/artifact-template/AUTHORING.md`.

**Before/after artifact, before the merge.** Every visible change publishes one dev3 artifact in its own task, also from a dev3 Agent chat: before and after side by side for each change, with a close-up when it is small. A screen that did not exist has no "before": say so. Never commit the artifact.

**Streamer mode, always.** Append `&streamer=on` to the app URL: it blurs account emails and labels, orgs, home paths, tunnel URLs and the remote-access QR (`decisions/2026/07/23/streamer-mode-css-blur-masking.md`). Any screenshot can end up in a PR or a recording. The only exception is a task about verifying the unmasked values: capture the minimum and say so.
