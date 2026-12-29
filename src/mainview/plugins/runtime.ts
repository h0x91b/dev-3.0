import * as React from "react";
import * as ReactJsxRuntime from "react/jsx-runtime";
import * as ReactDom from "react-dom";
import * as Cordis from "cordis";
import type { Context, Fiber } from "cordis";
import { extensionCommandId, extensionItemId, extensionViewId, HARNESS_SLOT_KINDS, type ExtensionsOverview, type InstalledExtension } from "../../shared/extensions";
import { EXTENSION_FAILURE_HISTORY_LIMIT, type ExtensionFailureKind, type ExtensionFailureRecord, type ExtensionFailureReport, type ExtensionFailuresSnapshot } from "../../shared/extension-failures";
import { api } from "../rpc";
import { getAppRoot, observeAppSlots, resetAppRootForTests } from "./root";
import type { SlotEntry, SlotItem, SlotRegistry } from "./slot-registry";
import { resetMenuRowFailuresForTests } from "./menu-rows";
import { reloadPage } from "../tab-close-guard";
import { collectFrozen, forgetFrozen, frozenExtensions, noteFinished, noteRunning, noteStarting } from "./tripwire";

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
const FIBER_ACTIVE = 2;
const FIBER_FAILED = 3;
// Persisted key; its board-era name stays, renaming it would forget every user's toggles.
const DISABLED_BUILTINS_KEY = "dev3-disabled-board-views";
const SKIP_EXTENSIONS_ONCE_KEY = "dev3-extensions-skip-once";
/** `?extensions=off`: the way out for a browser tab that shows no button. Read at import, before anything rewrites the URL. */
const OFF_BY_URL = typeof location !== "undefined" && new URLSearchParams(location.search).get("extensions") === "off";
/** A module or an `apply()` still pending after this is given up: loads are serialized, so it would hold up every other extension. */
let loadTimeoutMs = 30_000;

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

export function setLoadTimeoutForTests(ms: number): void {
	loadTimeoutMs = ms;
}

async function inTime<T>(work: PromiseLike<T>, what: string): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error(`${what} did not finish within ${Math.round(loadTimeoutMs / 1000)} s`)), loadTimeoutMs);
	});
	try {
		return await Promise.race([work, late]);
	} finally {
		clearTimeout(timer);
	}
}

let builtinPlugins: readonly BuiltinPlugin[] = [];
const builtinFibers = new Map<string, Fiber>();
/** The fibers built-in plugins' contexts point at (`plugin()` returns a wrapper whose prototype is that fiber). */
const builtinOwnFibers = new Set<Fiber>();
/** Per extension: its fiber, and the item ids its manifest declares, per slot name. */
const extensionFibers = new Map<string, { fiber: Fiber; declared: ReadonlyMap<string, ReadonlySet<string>> }>();
/** The index behind ownership lookups: each extension's current fiber, to its id. */
const fiberOwners = new Map<Fiber, string>();
let snapshot: RuntimeSnapshot = { overview: null, loads: {}, failures: {} };
const listeners = new Set<() => void>();
let guardInstalled = false;
/** Items registered while an extension starts, before its fiber is known: checked once it is. */
let unattributed: { slot: SlotRegistry<SlotItem>; entry: SlotEntry<SlotItem> }[] = [];
/** The extension whose module is being evaluated / started right now (loads are serialized). */
let loadingExtension: string | null = null;
const refusals = new Map<string, string>();
let syncChain: Promise<void> = Promise.resolve();
/** Per extension, the failures already sent to bun since it last (re)loaded: a crash that repeats every render is sent once. */
const sentFailures = new Map<string, Set<string>>();
/** Extensions whose plugin was reported running to bun since they last (re)loaded. */
const startedReported = new Set<string>();
/** Item ids reported as drawn since their extension last (re)loaded. */
const renderedReported = new Set<string>();
/** The code each extension was loaded from here, so bun can tell this window's reports from a newer version's. */
const loadedCodeHashes = new Map<string, string>();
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

/** Whether third-party code runs in this window, or is about to: known before the first line of it does. */
export function extensionsRun({ overview, loads }: RuntimeSnapshot): boolean {
	return Object.values(loads).some(({ state }) => state === "loaded") || (!!overview?.enabled && overview.extensions.some(({ status }) => status === "active"));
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
		if (run && !fiber) {
			const installed = builtin.install(root);
			builtinFibers.set(builtin.id, installed);
			builtinOwnFibers.add(Object.getPrototypeOf(installed) as Fiber);
		}
		if (!run && fiber) {
			builtinFibers.delete(builtin.id);
			builtinOwnFibers.delete(Object.getPrototypeOf(fiber) as Fiber);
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
		const id = fiberOwners.get(fiber);
		if (id !== undefined) return id;
		const parentFiber: Fiber | undefined = fiber.parent?.fiber;
		if (parentFiber === fiber) break;
		fiber = parentFiber;
	}
	return undefined;
}

/** Whether `ctx` runs inside one of dev3's own built-in plugins: not the bare root, not an extension. */
export function isBuiltinContext(ctx: Context): boolean {
	let fiber: Fiber | undefined = ctx.fiber;
	for (let depth = 0; fiber && depth < 64; depth++) {
		if (builtinOwnFibers.has(fiber)) return true;
		const parentFiber: Fiber | undefined = fiber.parent?.fiber;
		if (parentFiber === fiber) break;
		fiber = parentFiber;
	}
	return false;
}

/**
 * A caller outside the built-ins used a `builtin:` id. Its extension, when one can be named, fails and
 * unloads like any other refusal; the returned error is for `register` to throw either way.
 */
export function refuseReservedId(slot: SlotRegistry<SlotItem>, id: string, ctx: Context): Error {
	const error = `tried to register ${slot.noun} "${id}": builtin: ids are reserved for dev3's own plugins`;
	const owner = owningExtension(ctx) ?? loadingExtension;
	if (owner) {
		refusals.set(owner, error);
		reportExtensionFailure({ extensionId: owner, kind: "guard", message: error, slot: slot.name, itemId: id }, true);
		if (extensionFibers.has(owner)) unloadExtension(owner, { state: "failed", error });
	} else {
		console.error(`[extensions] ${error} (caller is not a plugin dev3 can attribute)`);
	}
	return new Error(error);
}

function describe(value: unknown): string {
	if (value instanceof Error) return value.message || value.name;
	if (typeof value === "string") return value;
	try {
		return JSON.stringify(value) ?? String(value);
	} catch {
		return String(value);
	}
}

function errorParts(err: unknown): { message: string; stack?: string } {
	if (!(err instanceof Error)) return { message: describe(err) };
	const cause = err.cause === undefined ? "" : ` (cause: ${describe(err.cause)})`;
	return { message: describe(err) + cause, stack: err.stack };
}

/**
 * The one way an extension failure leaves the renderer: a console line and a report to bun, which keeps
 * it for Settings and the CLI. Each distinct failure goes once per load of the extension, and at most
 * `EXTENSION_FAILURE_HISTORY_LIMIT` non-fatal ones do: a callback whose message varies per task cannot
 * flood bun. A failure that unloads the extension always goes.
 */
function reportExtensionFailure(report: ExtensionFailureReport, unloads = false): void {
	const key = [report.kind, report.slot ?? "", report.itemId ?? "", report.message].join("\u0000");
	const sent = sentFailures.get(report.extensionId) ?? new Set<string>();
	if (sent.has(key)) return;
	sentFailures.set(report.extensionId, sent);
	if (!unloads && sent.size >= EXTENSION_FAILURE_HISTORY_LIMIT) {
		if (sent.has(OVERFLOW_KEY)) return;
		sent.add(OVERFLOW_KEY);
		send({ extensionId: report.extensionId, kind: report.kind, message: "more failures followed; they are not reported until the extension loads again" }, false);
		return;
	}
	sent.add(key);
	// An item can crash inside the very registration that starts its plugin. "It runs" must reach bun first: it ends
	// the previous failure there, and arriving second it would erase this one.
	if (!unloads && extensionFibers.has(report.extensionId)) reportStarted(report.extensionId);
	send(report, unloads);
}

const OVERFLOW_KEY = "\u0000overflow";

/** A bundle runs from a one-off blob: URL, which means nothing to its author: name the file instead. */
function nameBundle(text: string): string {
	return text.replace(/blob:[^\s()]*?[0-9a-f]{8}-[0-9a-f-]{27}/gi, "index.js");
}

function send(raw: ExtensionFailureReport, unloads: boolean): void {
	const codeHash = loadedCodeHashes.get(raw.extensionId);
	const report: ExtensionFailureReport = {
		...raw,
		message: nameBundle(raw.message),
		...(raw.stack ? { stack: nameBundle(raw.stack) } : {}),
		...(codeHash ? { codeHash } : {}),
		...(unloads ? { unloaded: true as const } : {}),
	};
	console.error(`[extensions] ${report.extensionId} ${failureHeadline(report, unloads)}: ${report.message}`, report.stack ?? "");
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
function extensionOfItem(itemId: string): string | null {
	const sep = itemId.indexOf(":");
	if (sep <= 0 || itemId.startsWith("builtin:")) return null;
	const id = itemId.slice(0, sep);
	const known = extensionFibers.has(id) || snapshot.loads[id] !== undefined || !!snapshot.overview?.extensions.some((ext) => ext.id === id);
	return known ? id : null;
}

export function isExtensionItem(itemId: string): boolean {
	return extensionOfItem(itemId) !== null;
}

/** Notes that an extension's item is about to run, for the tripwire. False for a built-in, which needs no `itemFinished`. */
export function itemRunning(itemId: string): boolean {
	const id = extensionOfItem(itemId);
	if (!id) return false;
	noteRunning(id, loadedCodeHashes.get(id) ?? "", itemId);
	return true;
}

/** Runs one callback of an item under the tripwire. */
export function runItem<T>(itemId: string, callback: () => T): T {
	if (!itemRunning(itemId)) return callback();
	try {
		return callback();
	} finally {
		noteFinished();
	}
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

/** Tells bun once per load that the extension's plugin is running, which ends its current failure there. */
function reportStarted(id: string): void {
	if (startedReported.has(id)) return;
	startedReported.add(id);
	reportLoaded(id, false);
}

function reportLoaded(id: string, waiting: boolean): void {
	try {
		void Promise.resolve(api.request.reportExtensionLoaded({ id, codeHash: loadedCodeHashes.get(id), ...(waiting ? { waiting } : {}) })).catch(() => {});
	} catch {
		/* the host is unreachable: its stale failure clears on the next clean start */
	}
}

/** A slot host drew the item without a crash; sent once per load. A no-op for built-ins. */
export function reportSlotItemRendered(itemId: string): void {
	if (renderedReported.has(itemId)) return;
	const id = extensionOfItem(itemId);
	if (!id || !extensionFibers.has(id)) return;
	renderedReported.add(itemId);
	try {
		void Promise.resolve(api.request.reportExtensionRendered({ id, codeHash: loadedCodeHashes.get(id), itemId })).catch(() => {});
	} catch {
		/* only `dev3 extension status` reads it */
	}
}

/**
 * A plugin injecting `board` starts only once a board opens, long after `loadExtension` returned, and
 * Cordis fails its fiber for good when `apply()` throws. Watching each extension fiber reach FAILED (or
 * ACTIVE) catches that; a plain `ctx.logger.error` line changes no state and reports nothing.
 */
function watchPluginStates(root: Context): void {
	root.on("internal/status", (fiber) => {
		if (fiber.state !== FIBER_ACTIVE && fiber.state !== FIBER_FAILED) return;
		const owner = owningExtensionOfFiber(fiber);
		if (!owner) return;
		const own = extensionFibers.get(owner)?.fiber === fiber;
		if (fiber.state === FIBER_ACTIVE) {
			if (own) reportStarted(owner);
			return;
		}
		// `await()` rejects with what `apply()` threw, cause included.
		fiber.await().then(() => {}, (err: unknown) => onPluginFailed(owner, fiber, own, err));
	});
}

function onPluginFailed(owner: string, fiber: Fiber, own: boolean, err: unknown): void {
	const entry = extensionFibers.get(owner);
	if (!entry || (own && entry.fiber !== fiber)) return;
	const { message, stack } = errorParts(err);
	if (!own) {
		reportExtensionFailure({ extensionId: owner, kind: "apply", message: `a plugin it started failed: ${message}`, stack });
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
	watchPluginStates(getAppRoot());
	observeAppSlots((slot) => {
		slot.onRefused((id, ctx) => {
			const owner = owningExtension(ctx) ?? loadingExtension;
			if (!owner) return;
			const error = `tried to register ${slot.noun} "${id}", which another ${slot.noun} already owns`;
			refusals.set(owner, error);
			reportExtensionFailure({ extensionId: owner, kind: "guard", message: error, slot: slot.name, itemId: id }, true);
		});
		slot.onRegistered((entry) => enforceDeclared(slot, entry));
	});
}

/** Checks the one item that just landed, so loading N extensions costs N checks, not a rescan per change. */
function enforceDeclared(slot: SlotRegistry<SlotItem>, item: SlotEntry<SlotItem>): void {
	const owner = owningExtension(item.ctx);
	if (!owner) {
		if (loadingExtension) unattributed.push({ slot, entry: item });
		return;
	}
	const entry = extensionFibers.get(owner);
	if (entry && !entry.declared.get(slot.name)?.has(item.def.id)) {
		const error = `registered an undeclared ${slot.noun} "${item.def.id}"`;
		reportExtensionFailure({ extensionId: owner, kind: "guard", message: error, slot: slot.name, itemId: item.def.id }, true);
		unloadExtension(owner, { state: "failed", error });
	}
}

function enforceUnattributed(): void {
	const pending = unattributed;
	unattributed = [];
	for (const { slot, entry } of pending) if (slot.get(entry.def.id) === entry) enforceDeclared(slot, entry);
}

function trackExtensionFiber(id: string, fiber: Fiber, declared: ReadonlyMap<string, ReadonlySet<string>>): void {
	const previous = extensionFibers.get(id);
	if (previous) fiberOwners.delete(previous.fiber);
	extensionFibers.set(id, { fiber, declared });
	fiberOwners.set(fiber, id);
}

function unloadExtension(id: string, outcome?: ExtensionLoadState): void {
	const entry = extensionFibers.get(id);
	if (entry) {
		extensionFibers.delete(id);
		fiberOwners.delete(entry.fiber);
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
	// One entry per manifest kind, keyed by its slot name; a slot not listed here refuses the extension.
	const declared = new Map<string, ReadonlySet<string>>([
		["boardViews", new Set(manifest.contributes.boardViews.map((view) => extensionViewId(manifest.id, view.id)))],
		...HARNESS_SLOT_KINDS.map((kind) => [kind, new Set((manifest.contributes[kind] ?? []).map((item) => extensionItemId(manifest.id, item.id)))] as const),
		["commands", new Set((manifest.contributes.commands ?? []).map((command) => extensionCommandId(manifest.id, command.id)))],
	]);
	let url: string | null = null;
	installRegistryGuard();
	sentFailures.delete(ext.id);
	startedReported.delete(ext.id);
	for (const itemId of renderedReported) if (itemId.startsWith(`${ext.id}:`)) renderedReported.delete(itemId);
	if (ext.codeHash) loadedCodeHashes.set(ext.id, ext.codeHash);
	try {
		const source = await api.request.getExtensionSource({ id: ext.id });
		url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
		noteStarting(ext.id, ext.codeHash ?? "", "loading");
		const mod = (await inTime(importModule(url), "loading index.js")) as { default?: unknown };
		if (!isPlugin(mod.default)) throw new Error("index.js must default-export a Cordis plugin");
		loadingExtension = ext.id;
		refusals.delete(ext.id);
		unattributed = [];
		noteRunning(ext.id, ext.codeHash ?? "", "starting");
		const fiber = getAppRoot().plugin(mod.default as Parameters<Context["plugin"]>[0]);
		trackExtensionFiber(ext.id, fiber, declared);
		// `plugin()` hands back a thenable wrapper; the fiber a plugin's context points at is
		// what it resolves to, so ownership checks can only start once it has.
		const started = await inTime(fiber, "apply()");
		if (extensionFibers.has(ext.id)) trackExtensionFiber(ext.id, started, declared);
		enforceUnattributed();
		if (!extensionFibers.has(ext.id)) return; // unloaded by the guard while starting
		const refusal = refusals.get(ext.id);
		if (refusal) throw new Error(refusal);
		publish({ loads: { ...snapshot.loads, [ext.id]: { state: "loaded" } } });
		// Not before its plugin runs: one injecting `board` may still fail once a board opens.
		if (started.state === FIBER_ACTIVE) reportStarted(ext.id);
		else if (!startedReported.has(ext.id)) reportLoaded(ext.id, true);
	} catch (err) {
		const refusal = refusals.get(ext.id);
		const { message, stack } = errorParts(err);
		if (!refusal) reportExtensionFailure({ extensionId: ext.id, kind: "load", message, stack }, true);
		unloadExtension(ext.id, { state: "failed", error: refusal ?? message });
	} finally {
		noteFinished();
		loadingExtension = null;
		unattributed = [];
		if (url) URL.revokeObjectURL(url);
	}
}

/** Leaves off an extension that froze a window, until its code changes or the user switches it off and on. */
function leaveOffFrozen(ext: InstalledExtension): boolean {
	const mark = frozenExtensions()[ext.id];
	if (!mark) return false;
	if (mark.codeHash !== (ext.codeHash ?? "")) {
		forgetFrozen(ext.id);
		return false;
	}
	const error = `the window stopped responding while it ran (${mark.doing}), so dev3 left it off. Switch it off and on to try again.`;
	if (ext.codeHash) loadedCodeHashes.set(ext.id, ext.codeHash);
	reportExtensionFailure({ extensionId: ext.id, kind: "guard", message: error }, true);
	unloadExtension(ext.id, { state: "failed", error });
	return true;
}

async function reconcile(overview: ExtensionsOverview): Promise<void> {
	applyBuiltinPlugins(overview.disabledBuiltins);
	cacheDisabledBuiltins(overview.disabledBuiltins);
	let skipOnce = OFF_BY_URL;
	try {
		skipOnce ||= sessionStorage.getItem(SKIP_EXTENSIONS_ONCE_KEY) === "1";
		sessionStorage.removeItem(SKIP_EXTENSIONS_ONCE_KEY);
	} catch {
		/* no storage */
	}
	const wanted = overview.enabled && !skipOnce
		? // An extension with only an agent part has nothing for this window: dev3's turns load it, not the renderer.
			overview.extensions.filter((ext) => ext.status === "active" && ext.manifest?.main)
		: [];
	const wantedIds = new Set(wanted.map((ext) => ext.id));
	for (const id of [...extensionFibers.keys()]) if (!wantedIds.has(id)) unloadExtension(id);
	for (const id of Object.keys(snapshot.loads)) if (!wantedIds.has(id) && !extensionFibers.has(id)) unloadExtension(id);
	if (wanted.length > 0) exposeSharedModules();
	collectFrozen();
	for (const ext of overview.extensions) if (ext.disabled) forgetFrozen(ext.id);
	for (const ext of wanted) {
		if (extensionFibers.has(ext.id) || snapshot.loads[ext.id]?.state === "failed" || leaveOffFrozen(ext)) continue;
		await loadExtension(ext);
	}
}

async function refreshFailures(): Promise<void> {
	try {
		publish({ failures: await api.request.getExtensionFailures() });
	} catch (err) {
		console.warn("[extensions] could not read extension failures:", err);
	}
}

/** Bun pushes the changed record whenever any window reports, so every Settings screen stays current. */
function listenForFailures(): void {
	if (failuresListenerInstalled || typeof window === "undefined") return;
	failuresListenerInstalled = true;
	window.addEventListener("rpc:extensionFailuresChanged", (event) => {
		const detail = (event as CustomEvent<{ extensionId?: string; record?: ExtensionFailureRecord | null }>).detail;
		if (typeof detail?.extensionId !== "string") return;
		const failures = { ...snapshot.failures };
		if (detail.record) failures[detail.extensionId] = detail.record;
		else delete failures[detail.extensionId];
		publish({ failures });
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
	forgetFrozen(id);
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
	return !!overview?.enabled && overview.extensions.some((ext) => ext.status === "active" && ext.manifest?.main);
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
	builtinOwnFibers.clear();
	unattributed = [];
	extensionFibers.clear();
	fiberOwners.clear();
	snapshot = { overview: null, loads: {}, failures: {} };
	sentFailures.clear();
	startedReported.clear();
	renderedReported.clear();
	loadedCodeHashes.clear();
	listeners.clear();
	guardInstalled = false;
	loadingExtension = null;
	refusals.clear();
	noteFinished();
	loadTimeoutMs = 30_000;
	syncChain = Promise.resolve();
	resetMenuRowFailuresForTests();
}
