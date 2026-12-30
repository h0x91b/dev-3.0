import { defineAppSlot } from "../plugins/root";
import { SlotRegistry } from "../plugins/slot-registry";
import type { Context } from "cordis";
import type { Locale, TranslationKey } from "../i18n";
import type { AppActionContext } from "../app-actions";
import { isBuiltinItem } from "../plugins/slot-registry";
import { isBuiltinContext, refuseReservedId, reportSlotItemFailure, runItem } from "../plugins/runtime";
import { commandRunContext, toExtensionCommand, type ExtensionCommandDef, type ExtensionCommandItem } from "./public";

// Public since extension API 1.2.0: an extension registers the commands its manifest
// declares (`contributes.commands`) through the public contract in `public.ts`.
declare module "cordis" {
	interface Context {
		commands: CommandsRegistry;
	}
}

export type CommandCategory = "app" | "create" | "import" | "nav" | "git" | "devserver" | "task" | "terminal";

/** What context a command needs to be runnable in the current route. */
export type CommandScope = "always" | "project" | "task";

/** Where the palette is opened: the route's project and task, and the shell it runs in. */
export interface CommandContext {
	hasProject: boolean;
	hasTask: boolean;
	/**
	 * The current project is a virtual ("Operations") board: no git, dev server,
	 * setup/run scripts, or project terminal (its synthetic path is created lazily
	 * per task and has no repo). The palette hides those, like the inspector does.
	 */
	isVirtual?: boolean;
	/** The current project runs without the git workflow: no git or import commands. */
	gitless?: boolean;
	/** Browser remote mode (`dev3 remote`): host-local desktop effects are hidden. */
	remote?: boolean;
	/**
	 * The board views on offer, display names resolved. Each becomes a
	 * "Board view: X" command right after "Go to board" — built-ins and
	 * extensions alike, which the static native menu cannot list.
	 */
	boardViews?: readonly { id: string; name: string }[];
	/** The route's ids and the UI locale, for an extension command's `when`. */
	projectId?: string | null;
	taskId?: string | null;
	locale?: Locale;
	/** The route's task is a dev3 task. */
	harnessTask?: boolean;
}

/** One built-in ⇧⌘P palette command. It runs itself; nothing routes it by id. */
export interface CommandItem {
	/** `builtin:<name>` for built-ins. */
	id: string;
	/** Position in the palette's unfiltered list. */
	order: number;
	/** i18n key for the label shown (and fuzzy-matched) in the palette. */
	labelKey: TranslationKey;
	/** Interpolation values for `labelKey`, for commands generated at runtime. */
	labelVars?: Record<string, string>;
	category: CommandCategory;
	scope: CommandScope;
	/** The `keymap.ts` shortcut that does the same thing; the palette shows its combo. */
	shortcutId?: string;
	/** An extra visibility rule, on top of scope and the project kind. */
	when?: (ctx: CommandContext) => boolean;
	run: (ctx: AppActionContext) => void | Promise<void>;
}

export type BuiltinCommand = CommandItem & { origin: "builtin" };

/** What the slot holds. Origin comes from the id (`builtin:` or not), never from the def's shape. */
export type PaletteCommand = BuiltinCommand | ExtensionCommandItem;

export class CommandsRegistry extends SlotRegistry<PaletteCommand> {
	constructor(ctx: Context) {
		super(ctx, "commands", { kind: "contribute", noun: "command", builtinsFirst: true });
	}

	/**
	 * Built-ins keep their internal item; everything else goes through the public contract. A `builtin:`
	 * id is the key to the internal path, so only a caller inside a built-in plugin may use one.
	 */
	override register(def: CommandItem | ExtensionCommandDef): () => void {
		const id: unknown = def?.id;
		if (typeof id !== "string" || id.length === 0) throw new Error("A command needs an id: \"<extension id>:<command id>\"");
		if (!isBuiltinItem(id)) return super.register(toExtensionCommand(def as ExtensionCommandDef));
		// Reached through a plugin's context, `this.ctx` is the caller's (see SlotRegistry.register).
		if (!isBuiltinContext(this.ctx)) throw refuseReservedId(this, id, this.ctx);
		return super.register({ ...(def as CommandItem), origin: "builtin" });
	}
}

export const getCommandsRegistry = defineAppSlot((root) => new CommandsRegistry(root));

/** Runs a palette command; a throw or a rejection is logged, never escapes into the caller. */
export function runCommandSafely(command: PaletteCommand, ctx: AppActionContext, locale: Locale): void {
	const fail = (err: unknown) => {
		console.error(`[commands] ${command.id} failed`, err);
		reportSlotItemFailure("commands", command.id, "callback", "run() failed", err);
	};
	try {
		const result = command.origin === "extension" ? runItem(command.id, () => command.run(commandRunContext(ctx, locale))) : command.run(ctx);
		Promise.resolve(result).catch(fail);
	} catch (err) {
		fail(err);
	}
}
