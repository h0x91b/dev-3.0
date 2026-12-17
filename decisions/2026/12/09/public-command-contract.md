# Public command contract: the `commands` slot opens to extensions

## Context
`commands` (⇧⌘P) is the first internal slot to go public, so its shape is the template for every later one. The
internal item (`decisions/2026/11/21/commands-slot.md`) runs with the full `AppActionContext` (`AppState`, `dispatch`)
and labels through a host `TranslationKey`; neither may become the public contract. Trust stays honest full trust
(`decisions/2026/12/09/extensions-run-with-honest-full-trust.md`): the narrow context is the contract's shape, not a
security boundary.

## Decision
- **Manifest:** `contributes.commands: [{ id }]`, 0–32, ids only (`src/shared/extensions.ts`). A manifest lists at
  least one view or command; `boardViews` may now be empty. `loadExtension` (`plugins/runtime.ts`) adds a `commands`
  entry to the declared map, so the existing guard allows exactly those ids. `EXTENSION_API_VERSION` 1.1.0 → 1.2.0.
- **Public item** (`src/mainview/commands/public.ts`): `{ id, title, scope?, order?, when?, run }`.
  `CommandsRegistry.register` picks the path **by id origin**, never by shape: `builtin:` keeps `CommandItem`, anything
  else goes through `toExtensionCommand`, which copies only the public fields (a smuggled `labelKey`, `category` or
  `shortcutId` is dropped) and throws on a bad def, failing the plugin through the failure channel. Each field is read
  once; the title is snapshotted into a fresh frozen object from own string properties, so an inherited key, a getter
  or a later mutation cannot hand the palette a non-string (which crashed the whole app in review). A `builtin:` id is
  accepted only from a built-in plugin's fiber (`isBuiltinContext`): through `ctx.root` it used to pass the guard and
  get the full `AppActionContext`.
- **Engines floor:** a manifest with `contributes.commands` must admit nothing older than 1.2.0
  (`MANIFEST_KIND_SINCE`, `rangeStartsAtOrAbove`); on a 1.1 host the slot is undeclared and the whole extension unloads.
- **Narrow context:** `when(cmd)` gets `{ projectId, taskId, locale }`; `run(cmd)` adds `openDashboard()`,
  `openProject(id)` and `toast.info/success/error`. Frozen, built per run. Board work goes through a plugin that also
  injects `board` and its own `ctx.board`, so its commands exist only while a board is open: Cordis lifetimes, no
  extra API. No `openTask`: a task route needs ids an extension rarely has, and `ctx.board.openTask` covers the board
  case; adding it later is a minor bump.
- **Localisation:** `title` is a plain string or `{ en, ru?, es? }` with `en` required as the fallback. No host keys,
  no catalogue merge into dev3's i18n; `cmd.locale` lets toasts follow the UI.
- **No category:** the category only drives the row's right-hand label and the virtual/gitless hiding. An extension
  row shows "From <extension name>" there instead (/ux-principal: compliant with the bible's add-only rule; same copy as
  extension settings sections), and project-kind rules belong in its own `when`. Typing the extension's name finds its
  rows (`getSearchText`); the hint itself is not matched.
- **Order and failures:** `builtinsFirst` already lists every built-in first; `order` sorts among all extension
  commands. Scope is checked before `when`, so `when` never runs where the command cannot be offered. A throwing `when` hides its command and a
  throwing or rejecting `run` is logged; both report through `reportSlotItemFailure`. `when` must return exactly
  `true`. Running an extension command sends no telemetry.

## Risks
- Full trust: an extension can still reach internals by other means; the contract only says what is supported.
- A plugin injecting `board` loses its commands off the board; documented, because it is the point, but it can
  surprise authors expecting them everywhere.
- Titles are not checked for collisions with built-ins; the "From …" hint is the disambiguation.

## Alternatives considered
- A separate `ctx.extensionCommands` service: two registries for one palette, and built-ins would not register through
  the slot call that is now public.
- Discriminating by shape (`title` vs `labelKey`): an extension could pass `labelKey` and get the internal context.
- Titles in the manifest (VS Code style): duplicates the runtime title; the consent dialog shows a count instead.
- A host-translated `titleKey` with an extension-shipped catalogue: a bigger i18n contract for no gain at this size.
