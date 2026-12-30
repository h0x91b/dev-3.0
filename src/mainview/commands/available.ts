import { useSyncExternalStore } from "react";
import { boardViewAction } from "../board-views/view-commands";
import { openBoardView } from "../app-actions";
import { getCommandsRegistry, type BuiltinCommand, type CommandCategory, type CommandContext, type PaletteCommand } from "./registry";
import type { TranslationKey } from "../i18n";
import { reportSlotItemFailure, runItem } from "../plugins/runtime";
import { commandWhenContext } from "./public";

export const COMMAND_CATEGORY_KEY: Record<CommandCategory, TranslationKey> = {
	app: "command.category.app",
	create: "command.category.create",
	import: "command.category.import",
	nav: "command.category.nav",
	git: "command.category.git",
	devserver: "command.category.devserver",
	task: "command.category.task",
	terminal: "command.category.terminal",
};

/** The board-view commands follow this one. */
export const BOARD_COMMAND_ID = "builtin:view-board";

export function useRegisteredCommands(): readonly PaletteCommand[] {
	const registry = getCommandsRegistry();
	const entries = useSyncExternalStore(registry.subscribe, registry.list);
	return entries.map((entry) => entry.def);
}

function boardViewCommands(ctx: CommandContext): BuiltinCommand[] {
	return (ctx.boardViews ?? []).map((view, order) => ({
		origin: "builtin",
		id: boardViewAction(view.id),
		order,
		labelKey: "command.boardView",
		labelVars: { name: view.name },
		category: "nav",
		scope: "project",
		run: (actionCtx) => openBoardView(actionCtx, view.id),
	}));
}

function hiddenByProjectKind(command: PaletteCommand, ctx: CommandContext): boolean {
	// An extension command has no category; its own `when` decides.
	if (command.origin === "extension") return false;
	// An Operations board has no repository, so nothing could have run "in" it —
	// an import scan would always answer nothing.
	if (ctx.isVirtual && (command.category === "git" || command.category === "devserver" || command.category === "import")) return true;
	return Boolean(ctx.gitless && (command.category === "git" || command.category === "import"));
}

/** A throwing rule drops only its own command, never the whole palette. */
function isWhenMet(command: PaletteCommand, ctx: CommandContext): boolean {
	try {
		// `=== true`: an extension's rule shows its command only on a real yes.
		return command.origin === "extension" ? runItem(command.id, () => command.when!(commandWhenContext(ctx))) === true : command.when!(ctx);
	} catch (err) {
		console.error(`[commands] "${command.id}" visibility rule failed`, err);
		reportSlotItemFailure("commands", command.id, "callback", "when() threw", err);
		return false;
	}
}

/** Commands runnable in the current route context, in palette order. */
export function availableCommands(commands: readonly PaletteCommand[], ctx: CommandContext): PaletteCommand[] {
	const views = boardViewCommands(ctx);
	return commands
		.flatMap((command) => (command.id === BOARD_COMMAND_ID ? [command, ...views] : [command]))
		.filter((command) => {
			if (hiddenByProjectKind(command, ctx)) return false;
			// Scope first: a `when` never runs where its command could not be offered anyway.
			if (command.scope === "task" && !ctx.hasTask) return false;
			if (command.scope === "project" && !ctx.hasProject) return false;
			return !command.when || isWhenMet(command, ctx);
		});
}
