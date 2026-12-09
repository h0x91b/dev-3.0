import * as React from "react";
import * as ReactJsxRuntime from "react/jsx-runtime";
import * as ReactDom from "react-dom";
import * as Cordis from "cordis";
import type { Context, Fiber } from "cordis";
import { extensionViewId, type ExtensionsOverview, type InstalledExtension } from "../../shared/extensions";
import type { ExtensionFailureKind, ExtensionFailureReport, ExtensionFailuresSnapshot } from "../../shared/extension-failures";
import { api } from "../rpc";
import { getAppRoot, observeAppSlots, resetAppRootForTests } from "./root";
import type { SlotItem, SlotRegistry } from "./slot-registry";
import { resetMenuRowFailuresForTests } from "./menu-rows";
import { reloadPage } from "../tab-close-guard";

/**
 * The plugin runtime: which built-ins run, and the third-party extensions loaded
 * from `~/.dev3.0/extensions` (spec §4.3). Everything here applies live —
 * toggling a built-in or the kill switch never needs a restart.
 */

/** One of dev3's own plugins. A `required` one is the fallback of its slot and always runs (D16). */
export interface BuiltinPlugin {
	id: string;
	required?: boolean;
	install(ctx: Context): Fiber;
}

/** `FiberState` is an ambient const enum, so not readable under isolatedModules. */
const FIBER_LOADING = 1;
const FIBER_FAILED = 3;
// Persisted key; its board-era name stays, renaming it would forget every user's toggles.
const DISABLED_BUILTINS_KEY = "dev3-disabled-board-views";
const SKIP_EXTENSIONS_ONCE_KEY = "dev3-extensions-skip-once";

export type ExtensionLoadState = { state: "loaded" } | { state: "failed"; error: string };

interface RuntimeSnapshot {
	overview: ExtensionsOverview | null;
	/** Renderer-side outcome per extension id; only extensions this window tried to run appear. */
	loads: Readonly<Record<string, ExtensionLoadState>>;
	/** Bun's failure state for every extension, from every window: the current failure and a short history. */
	failures: ExtensionFailuresSnapshot;
}

// A blob: URL module resolves its bare imports through the document's import map.
let importModule: (url: string) => Promise<unknown> = (url) => import(/* @vite-ignore */ url);

/** happy-dom cannot evaluate a blob: module, so loader tests hand in the module themselves. */
export function setExtensionImporterForTests(importer: (url: string) => Promise<unknown>): void {
	importModule = importer;
}

let builtinPlugins: readonly BuiltinPlugin[] = [];
const builtinFibers = new Map<string, Fiber>();
/** Per extension: its fiber, and the item ids its manifest declares, per slot name. */
const extensionFibers = new Map<string, { fiber: Fiber; declared: ReadonlyMap<string, ReadonlySet<string>> }>();
let snapshot: RuntimeSnapshot = { overview: null, loads: {}, failures: {} };
const listeners = new Set<() => void>();
let guardInstalled = false;
const guardedSlots = new Set<SlotRegistry<SlotItem>>();
/** The extension whose module is being evaluated / started right now (loads are serialized). */
let loadingExtension: string | null = null;
const refusals = new Map<string, string>();
let syncChain: Promise<void> = Promise.resolve();
/** Per extension, the failures already sent to bun since it last (re)loaded: a crash that repeats every render is sent once. */
const sentFailures = new Map<string, Set<string>>();
let failuresListenerInstalled = false;

function publish(next: Partial<RuntimeSnapshot>): void {
	snapshot = { ...snapshot, ...next };
	for (const listener of listeners) listener();
}

export function subscribePlugins(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function getPluginsSnapshot(): RuntimeSnapshot {
	return snapshot;
}

function readCachedDisabledBuiltins(): string[] {
	try {
		const raw = JSON.parse(localStorage.getItem(DISABLED_BUILTINS_KEY) ?? "[]");
		// A stale or edited cache can only name built-ins the user may switch off, never a required one.
		// The host filters by TOGGLEABLE_BUILTIN_VIEWS; board-views/__tests__/builtins.test.ts keeps the two in step.
		const toggleable = new Set(builtinPlugins.filter((builtin) => !builtin.required).map((builtin) => builtin.id));
		return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string" && toggleable.has(id)) : [];
	} catch {
		return [];
	}
}

function cacheDisabledBuiltins(ids: readonly string[]): void {
	try {
		localStorage.setItem(DISABLED_BUILTINS_KEY, JSON.stringify(ids));
	} catch {
		/* storage unavailable: the next launch reconciles a frame later instead */
	}
}

/** Runs each built-in unless the user switched it off. A required one always runs (D16). */
export function applyBuiltinPlugins(disabled: readonly string[], builtins: readonly BuiltinPlugin[] = builtinPlugins): void {
	const root = getAppRoot();
	for (const builtin of builtins) {
		const run = builtin.required === true || !disabled.includes(builtin.id);
		const fiber = builtinFibers.get(builtin.id);
		if (run && !fiber) builtinFibers.set(builtin.id, builtin.install(root));
		if (!run && fiber) {
			builtinFibers.delete(builtin.id);
			void fiber.dispose();
		}
	}
}

/** Bare `react` / `react-dom` / `cordis` imports in an extension resolve here, via the import map in index.html. */
function exposeSharedModules(): void {
	(globalThis as Record<string, unknown>).__dev3SharedModules = {
		react: React,
		"react/jsx-runtime": ReactJsxRuntime,
		"react-dom": ReactDom,
		cordis: Cordis,
	};
}

/** The extension whose plugin tree this context belongs to, if any. */
function owningExtension(ctx: Context): string | undefined {
	return owningExtensionOfFiber(ctx.fiber);
}

function owningExtensionOfFiber(start: Fiber | undefined): string | undefined {
	let fiber: Fiber | undefined = start;
	for (let depth = 0; fiber && depth < 64; depth++) {
		for (const [id, entry] of extensionFibers) if (entry.fiber === fiber) return id;
		const parentFiber: Fiber | undefined = fiber.parent?.fiber;
		if (parentFiber === fiber) break;
		fiber = parentFiber;
	}
	return undefined;
}

function errorParts(err: unknown): { message: string; stack?: string } {
	if (err instanceof Error) return { message: err.message || err.name, stack: err.stack };
	return { message: String(err) };
}

/**
 * The one way an extension failure leaves the renderer: a console line, then a report to bun,
 * which keeps it for Settings and the CLI. Each distinct failure goes once per load of the extension.
 */
function reportExtensionFailure(report: ExtensionFailureReport, unloads = false): void {
	console.error(`[extensions] ${report.extensionId} ${failureHeadline(report, unloads)}: ${report.message}`, report.stack ?? "");
	const key = [report.kind, report.slot ?? "", report.itemId ?? "", report.message].join("\u0000");
	const sent = sentFailures.get(report.extensionId) ?? new Set<string>();
	if (sent.has(key)) return;
	sent.add(key);
	sentFailures.set(report.extensionId, sent);
	try {
		void Promise.resolve(api.request.reportExtensionFailure(report)).catch((err) => console.warn("[extensions] could not report a failure:", err));
	} catch (err) {
		console.warn("[extensions] could not report a failure:", err);
	}
}

function failureHeadline({ kind, slot, itemId }: ExtensionFailureReport, unloads: boolean): string {
	if (kind === "apply") return "failed to start";
	if (unloads) return "failed to load";
	return itemId ? `${kind} failure in ${slot ?? "a slot"} item ${itemId}` : `${kind} failure`;
}

/** The extension that owns a registered item id (`<extension id>:<local id>`), or null for a built-in or an unknown one. */
export function extensionOfItem(itemId: string): string | null {
	const sep = itemId.indexOf(":");
	if (sep <= 0 || itemId.startsWith("builtin:")) return null;
	const id = itemId.slice(0, sep);
	const known = extensionFibers.has(id) || snapshot.loads[id] !== undefined || !!snapshot.overview?.extensions.some((ext) => ext.id === id);
	return known ? id : null;
}

/**
 * A slot host tells the runtime that one item failed: it threw while rendering, a callback threw,
 * or the host refused it. `what` prefixes the error's message ("when() threw"); a render crash needs none.
 * A no-op for built-ins, which keep their own diagnostics.
 */
export function reportSlotItemFailure(slot: string, itemId: string, kind: Extract<ExtensionFailureKind, "render" | "callback" | "guard">, what: string, err?: unknown): void {
	const extensionId = extensionOfItem(itemId);
	if (!extensionId) return;
	const parts = err === undefined ? { message: what } : errorParts(err);
	const message = !what || err === undefined || parts.message === what ? parts.message : `${what}: ${parts.message}`;
	reportExtensionFailure({ extensionId, kind, message, stack: parts.stack, slot, itemId });
}

/**
 * Cordis logs a plugin's own errors (an `apply()` that throws once its injections arrive, a failing
 * effect or cleanup) to its logger, which prints nothing by default. This is where those reach us.
 */
function exportPluginErrors(root: Context): void {
	root.logger.exporter({
		levels: { default: 0 },
		export(message) {
			if (message.type !== "error") return;
			const fiber = message.fiber?.deref();
			const owner = owningExtensionOfFiber(fiber);
			if (!fiber || !owner) return;
			const err = message.args.find((arg) => arg instanceof Error) ?? message.args[0];
			// Logged while the extension's own fiber is starting: its `apply()` threw, and Cordis
			// fails the fiber for good. Anything else (an effect, a child plugin) leaves it running.
			const startFailed = fiber.state === FIBER_LOADING && extensionFibers.get(owner)?.fiber === fiber;
			queueMicrotask(() => onPluginError(owner, err, startFailed));
		},
	});
}

function onPluginError(owner: string, err: unknown, startFailed: boolean): void {
	if (!extensionFibers.has(owner)) return;
	const { message, stack } = errorParts(err);
	if (!startFailed) {
		reportExtensionFailure({ extensionId: owner, kind: "effect", message, stack });
		return;
	}
	// A refused registration was reported when it happened; the throw it caused adds nothing.
	const refusal = refusals.get(owner);
	if (!refusal) reportExtensionFailure({ extensionId: owner, kind: "apply", message, stack }, true);
	unloadExtension(owner, { state: "failed", error: refusal ?? message });
}

/**
 * An extension may register only the items its manifest declares, under its own
 * prefix. Anything else — a `builtin:` id, another extension's id — unloads it.
 * The guard covers every slot on the app root, including slots defined later.
 */
function installRegistryGuard(): void {
	if (guardInstalled) return;
	guardInstalled = true;
	exportPluginErrors(getAppRoot());
	observeAppSlots((slot) => {
		guardedSlots.add(slot);
		slot.onRefused((id, ctx) => {
			const owner = owningExtension(ctx) ?? loadingExtension;
			if (!owner) return;
			const error = `tried to register ${slot.noun} "${id}", which another ${slot.noun} already owns`;
			refusals.set(owner, error);
			reportExtensionFailure({ extensionId: owner, kind: "guard", message: error, slot: slot.name, itemId: id }, true);
		});
		slot.subscribe(enforceDeclaredItems);
	});
}

function enforceDeclaredItems(): void {
	for (const slot of guardedSlots) {
		for (const item of slot.list()) {
			const owner = owningExtension(item.ctx);
			if (!owner) continue;
			const entry = extensionFibers.get(owner);
			if (entry && !entry.declared.get(slot.name)?.has(item.def.id)) {
				const error = `registered an undeclared ${slot.noun} "${item.def.id}"`;
				reportExtensionFailure({ extensionId: owner, kind: "guard", message: error, slot: slot.name, itemId: item.def.id }, true);
				unloadExtension(owner, { state: "failed", error });
			}
		}
	}
}

function unloadExtension(id: string, outcome?: ExtensionLoadState): void {
	const entry = extensionFibers.get(id);
	if (entry) {
		extensionFibers.delete(id);
		void entry.fiber.dispose();
	}
	const loads = { ...snapshot.loads };
	if (outcome) loads[id] = outcome;
	else delete loads[id];
	publish({ loads });
}

function isPlugin(value: unknown): boolean {
	return typeof value === "function" || (!!value && typeof value === "object" && typeof (value as { apply?: unknown }).apply === "function");
}

async function loadExtension(ext: InstalledExtension): Promise<void> {
	const manifest = ext.manifest!;
	// The manifest knows one kind today; each new kind adds its slot name here.
	const declared = new Map([["boardViews", new Set(manifest.contributes.boardViews.map((view) => extensionViewId(manifest.id, view.id)))]]);
	let url: string | null = null;
	installRegistryGuard();
	sentFailures.delete(ext.id);
	try {
		const source = await api.request.getExtensionSource({ id: ext.id });
		url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
		const mod = (await importModule(url)) as { default?: unknown };
		if (!isPlugin(mod.default)) throw new Error("index.js must default-export a Cordis plugin");
		loadingExtension = ext.id;
		refusals.delete(ext.id);
		const fiber = getAppRoot().plugin(mod.default as Parameters<Context["plugin"]>[0]);
		extensionFibers.set(ext.id, { fiber, declared });
		// `plugin()` hands back a thenable wrapper; the fiber a plugin's context points at is
		// what it resolves to, so ownership checks can only start once it has.
		const started = await fiber;
		const entry = extensionFibers.get(ext.id);
		if (entry) entry.fiber = started;
		enforceDeclaredItems();
		if (!extensionFibers.has(ext.id)) return; // unloaded by the guard while starting
		const refusal = refusals.get(ext.id);
		if (refusal) throw new Error(refusal);
		if (started.state === FIBER_FAILED) throw new Error("its plugin failed to start");
		publish({ loads: { ...snapshot.loads, [ext.id]: { state: "loaded" } } });
		try {
			void Promise.resolve(api.request.reportExtensionLoaded({ id: ext.id })).catch(() => {});
		} catch {
			/* the host is unreachable: its stale failure clears on the next clean load */
		}
	} catch (err) {
		const refusal = refusals.get(ext.id);
		const { message, stack } = errorParts(err);
		if (!refusal) reportExtensionFailure({ extensionId: ext.id, kind: "load", message, stack }, true);
		unloadExtension(ext.id, { state: "failed", error: refusal ?? message });
	} finally {
		loadingExtension = null;
		if (url) URL.revokeObjectURL(url);
	}
}

async function reconcile(overview: ExtensionsOverview): Promise<void> {
	applyBuiltinPlugins(overview.disabledBuiltins);
	cacheDisabledBuiltins(overview.disabledBuiltins);
	let skipOnce = false;
	try {
		skipOnce = sessionStorage.getItem(SKIP_EXTENSIONS_ONCE_KEY) === "1";
		sessionStorage.removeItem(SKIP_EXTENSIONS_ONCE_KEY);
	} catch {
		/* no storage */
	}
	const wanted = overview.enabled && !skipOnce
		? overview.extensions.filter((ext) => ext.status === "active" && ext.manifest)
		: [];
	const wantedIds = new Set(wanted.map((ext) => ext.id));
	for (const id of [...extensionFibers.keys()]) if (!wantedIds.has(id)) unloadExtension(id);
	for (const id of Object.keys(snapshot.loads)) if (!wantedIds.has(id) && !extensionFibers.has(id)) unloadExtension(id);
	if (wanted.length > 0) exposeSharedModules();
	for (const ext of wanted) {
		if (!extensionFibers.has(ext.id) && snapshot.loads[ext.id]?.state !== "failed") await loadExtension(ext);
	}
}

async function refreshFailures(): Promise<void> {
	try {
		publish({ failures: await api.request.getExtensionFailures() });
	} catch (err) {
		console.warn("[extensions] could not read extension failures:", err);
	}
}

/** Bun pushes the whole failure state whenever any window reports, so every Settings screen stays current. */
function listenForFailures(): void {
	if (failuresListenerInstalled || typeof window === "undefined") return;
	failuresListenerInstalled = true;
	window.addEventListener("rpc:extensionFailuresChanged", (event) => {
		const failures = (event as CustomEvent<{ failures?: ExtensionFailuresSnapshot }>).detail?.failures;
		if (failures) publish({ failures });
	});
}

/**
 * Re-reads the host's extension state and brings this window in line with it.
 * Serialized, so two quick toggles never race two loads of one extension.
 */
export function syncPlugins(): Promise<ExtensionsOverview | null> {
	listenForFailures();
	const run = syncChain.then(async () => {
		try {
			const overview = await api.request.listExtensions();
			publish({ overview });
			void refreshFailures();
			await reconcile(overview);
			return overview;
		} catch (err) {
			console.warn("[extensions] could not read extension state:", err);
			return null;
		}
	});
	syncChain = run.then(() => undefined);
	return run;
}

/**
 * The display name of the extension behind `itemId` when that extension failed to
 * load, so a slot showing its fallback instead can say why. Null for a built-in or a healthy one.
 */
export function failedExtensionForItem(state: Pick<RuntimeSnapshot, "overview" | "loads">, itemId: string): string | null {
	const sep = itemId.indexOf(":");
	if (sep <= 0 || itemId.startsWith("builtin:")) return null;
	const id = itemId.slice(0, sep);
	if (state.loads[id]?.state !== "failed") return null;
	return state.overview?.extensions.find((ext) => ext.id === id)?.manifest?.name ?? id;
}

/** Forget a failure so the next sync retries it (after the user reinstalls or re-enables it). */
export function clearExtensionFailure(id: string): void {
	sentFailures.delete(id);
	if (!snapshot.loads[id]) return;
	const loads = { ...snapshot.loads };
	delete loads[id];
	publish({ loads });
}

/** At renderer start: built-ins synchronously (from the last known toggles), then the host's real state. */
export function startPlugins(builtins: readonly BuiltinPlugin[]): void {
	builtinPlugins = builtins;
	listenForFailures();
	installRegistryGuard();
	applyBuiltinPlugins(readCachedDisabledBuiltins());
	void syncPlugins();
}

/** Whether any third-party code runs in this window — the crash screens offer their escape only then. */
export function hasLoadedExtensions(): boolean {
	if (extensionFibers.size > 0) return true;
	const overview = snapshot.overview;
	return !!overview?.enabled && overview.extensions.some((ext) => ext.status === "active");
}

/**
 * The crash-screen escape: turn the kill switch off and reload. If the host cannot
 * be reached, the reload still skips extensions once, so a broken one never locks the user out.
 */
export async function restartWithExtensionsOff(): Promise<void> {
	try {
		sessionStorage.setItem(SKIP_EXTENSIONS_ONCE_KEY, "1");
	} catch {
		/* no storage */
	}
	await Promise.race([
		api.request.setExtensionsEnabled({ enabled: false }).catch(() => {}),
		new Promise((resolve) => setTimeout(resolve, 3000)),
	]);
	reloadPage();
}

export function setExtensionLoadForTests(id: string, load: ExtensionLoadState): void {
	publish({ loads: { ...snapshot.loads, [id]: load } });
}

/** Resets the app root too: the guard watches the root's slots, so one cannot be reset without the other. */
export function resetPluginsForTests(): void {
	resetAppRootForTests();
	builtinPlugins = [];
	builtinFibers.clear();
	guardedSlots.clear();
	extensionFibers.clear();
	snapshot = { overview: null, loads: {}, failures: {} };
	sentFailures.clear();
	listeners.clear();
	guardInstalled = false;
	loadingExtension = null;
	refusals.clear();
	syncChain = Promise.resolve();
	resetMenuRowFailuresForTests();
}
