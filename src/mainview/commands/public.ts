import type { Locale } from "../i18n";
import { toast } from "../toast";
import { navigateTo, type AppActionContext } from "../app-actions";
import { projectIdForRoute, routeTaskId } from "../state";

/**
 * The public command contract (extension API 1.2.0): what an extension registers into
 * `ctx.commands` and the narrow context its `when` and `run` receive. Built-ins keep their
 * internal path (`CommandItem`, full `AppActionContext`); nothing here hands out app state.
 * Record: `decisions/2026/12/09/public-command-contract.md`.
 */

/** A plain string, or one string per locale with `en` as the fallback. */
export type CommandTitle = string | ({ en: string } & Partial<Record<Locale, string>>);

/** Where a command is offered: everywhere, with a current project, or with a current task. */
export type PublicCommandScope = "always" | "project" | "task";

/** What `when` reads: where the palette was opened. */
export interface CommandWhenContext {
	readonly projectId: string | null;
	readonly taskId: string | null;
	readonly locale: Locale;
}

/** What `run` receives: the same facts plus the few things a command may do to the app. */
export interface CommandRunContext extends CommandWhenContext {
	openDashboard(): void;
	openProject(projectId: string): void;
	readonly toast: {
		info(message: string): void;
		success(message: string): void;
		error(message: string): void;
	};
}

/** What an extension passes to `ctx.commands.register`. */
export interface ExtensionCommandDef {
	/** `<extension id>:<command id>`, as declared in the manifest. */
	id: string;
	title: CommandTitle;
	scope?: PublicCommandScope;
	/** Order among this extension's commands; extensions always list after every built-in. */
	order?: number;
	when?: (cmd: CommandWhenContext) => boolean;
	run: (cmd: CommandRunContext) => void | Promise<void>;
}

/** An extension command as the registry stores it: only the public fields, checked. */
export interface ExtensionCommandItem {
	origin: "extension";
	id: string;
	order: number;
	title: CommandTitle;
	scope: PublicCommandScope;
	when?: (cmd: CommandWhenContext) => boolean;
	run: (cmd: CommandRunContext) => void | Promise<void>;
}

const MAX_TITLE = 80;
const SCOPES: readonly PublicCommandScope[] = ["always", "project", "task"];

function isTitleText(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0 && value.length <= MAX_TITLE;
}

function isTitle(value: unknown): value is CommandTitle {
	if (isTitleText(value)) return true;
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const map = value as Record<string, unknown>;
	return isTitleText(map.en) && Object.values(map).every(isTitleText);
}

/**
 * Copies only the public fields, so an extension cannot opt into the internal path by
 * passing `labelKey`, `category` or a `run` that expects app state. Throws on a bad def,
 * which fails the registering plugin and reports through the failure channel.
 */
export function toExtensionCommand(def: ExtensionCommandDef): ExtensionCommandItem {
	const { id, title, scope = "always", order = 0, when, run } = (def ?? {}) as Partial<ExtensionCommandDef>;
	if (!isTitle(title)) throw new Error(`Command "${id}" needs a title: a string or { en, ... } of 1-${MAX_TITLE} chars`);
	if (!SCOPES.includes(scope)) throw new Error(`Command "${id}" has an unknown scope "${String(scope)}"`);
	if (typeof run !== "function") throw new Error(`Command "${id}" needs a run(cmd) function`);
	if (when !== undefined && typeof when !== "function") throw new Error(`Command "${id}" has a when that is not a function`);
	if (typeof order !== "number" || !Number.isFinite(order)) throw new Error(`Command "${id}" has an order that is not a number`);
	return { origin: "extension", id: id as string, order, title, scope, when, run };
}

export function resolveCommandTitle(title: CommandTitle, locale: Locale): string {
	return typeof title === "string" ? title : (title[locale] ?? title.en);
}

export function commandWhenContext(where: { projectId?: string | null; taskId?: string | null; locale?: Locale }): CommandWhenContext {
	return Object.freeze({ projectId: where.projectId ?? null, taskId: where.taskId ?? null, locale: where.locale ?? "en" });
}

function requireId(value: unknown, what: string): string {
	if (typeof value !== "string" || value.length === 0) throw new TypeError(`${what} must be a non-empty string`);
	return value;
}

/** Built from the app at run time; the command keeps nothing that reaches past it. */
export function commandRunContext(app: AppActionContext, locale: Locale): CommandRunContext {
	const where = commandWhenContext({ projectId: projectIdForRoute(app.state.route), taskId: routeTaskId(app.state.route), locale });
	const say = (variant: "info" | "success" | "error") => (message: string) => {
		toast[variant](String(message));
	};
	return Object.freeze({
		...where,
		openDashboard: () => navigateTo(app, { screen: "dashboard" }),
		openProject: (projectId: string) => navigateTo(app, { screen: "project", projectId: requireId(projectId, "openProject(projectId)") }),
		toast: Object.freeze({ info: say("info"), success: say("success"), error: say("error") }),
	});
}
