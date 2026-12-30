import { useSyncExternalStore } from "react";
import { useLocale, useT } from "../i18n";
import { availableCommands, COMMAND_CATEGORY_KEY, useRegisteredCommands } from "../commands/available";
import type { CommandContext, PaletteCommand } from "../commands/registry";
import { resolveCommandTitle } from "../commands/public";
import { getPluginsSnapshot, subscribePlugins } from "../plugins/runtime";
import { PaletteShell } from "./PaletteShell";
import { useRegisteredBoardViews } from "../board-views/react";
import { useViewLabel } from "../board-views/BoardViewChrome";
import { useNarrowViewport } from "../hooks/useNarrowViewport";
import { CAROUSEL_MAX_WIDTH } from "./MobileBoardCarousel";
import { paletteShortcutKeys } from "../keymap";
import { spaceModifierGlyphs } from "../keymap-bindings";
import { useKeymapVersion } from "../keymap-store";
import { withFormerAgentNames } from "../../shared/own-agent-name";
import { isMac, isRemote } from "../utils/platform";

interface CommandPaletteModalProps {
	/** Which scopes are runnable in the current route. */
	context: CommandContext;
	/** Runs the picked command; the caller supplies the route it acts on. */
	onRun: (command: PaletteCommand) => void;
	onClose: () => void;
}

/**
 * Cmd/Ctrl+Shift+P action palette — the action counterpart to the Cmd+Shift+K
 * navigation palette. Lists the commands registered into the `commands` slot that
 * are runnable in the current route context, fuzzy-filtered by label; Enter runs
 * the highlighted one (see App `runCommand`).
 */
function CommandPaletteModal({ context, onRun, onClose }: CommandPaletteModalProps) {
	const t = useT();
	const [locale] = useLocale();
	const { overview } = useSyncExternalStore(subscribePlugins, getPluginsSnapshot);
	const registeredViews = useRegisteredBoardViews();
	const labelOf = useViewLabel();
	const narrow = useNarrowViewport(CAROUSEL_MAX_WIDTH);
	// One command per offered view, only when there is a choice to make (same rule as the switcher).
	const offered = registeredViews.filter((view) => !narrow || view.def.supportsNarrow);
	const boardViews = offered.length > 1 ? offered.map((view) => ({ id: view.def.id, name: labelOf(view) })) : [];
	const registered = useRegisteredCommands();
	const commands = availableCommands(registered, { ...context, boardViews, locale });
	const labelOfCommand = (c: PaletteCommand) => (c.origin === "extension" ? resolveCommandTitle(c.title, locale) : t(c.labelKey, c.labelVars));
	/** An extension's display name from its manifest; its id when the overview has not arrived. */
	const sourceOf = (c: PaletteCommand) => {
		const extensionId = c.id.slice(0, c.id.indexOf(":"));
		return overview?.extensions.find((ext) => ext.id === extensionId)?.manifest?.name ?? extensionId;
	};
	// Rows show the RESOLVED combo, so a rebind in Settings repaints them.
	useKeymapVersion();
	const mac = isMac();
	const remote = isRemote();

	return (
		<PaletteShell<PaletteCommand>
			items={commands}
			getKey={(c) => c.id}
			getText={labelOfCommand}
			// Typing an extension's name finds its commands; the hint itself is not matched.
			getSearchText={(c) => withFormerAgentNames(c.origin === "extension" ? `${labelOfCommand(c)} ${sourceOf(c)}` : labelOfCommand(c))}
			onSelect={onRun}
			onClose={onClose}
			placeholder={t("commandPalette.placeholder")}
			ariaLabel={t("commandPalette.title")}
			hint={t("commandPalette.hint")}
			noResults={t("commandPalette.noResults")}
			testId="command-palette"
			renderItemRight={(c) => {
				if (c.origin === "extension") {
					return (
						<span data-testid="command-source" className="text-fg-3 text-xs flex-shrink-0 truncate max-w-[12rem]">
							{t("commandPalette.fromExtension", { name: sourceOf(c) })}
						</span>
					);
				}
				const keys = c.shortcutId ? paletteShortcutKeys(c.shortcutId, mac, remote) : "";
				return (
					<span className="flex items-center gap-2 flex-shrink-0">
						{keys && (
							<kbd
								data-testid="command-shortcut"
								className="font-mono text-xs text-fg-2 bg-elevated border border-edge rounded px-1.5 py-px leading-4 whitespace-nowrap"
							>
								{spaceModifierGlyphs(keys)}
							</kbd>
						)}
						<span className="text-fg-3 text-xs">{t(COMMAND_CATEGORY_KEY[c.category])}</span>
					</span>
				);
			}}
		/>
	);
}

export default CommandPaletteModal;
