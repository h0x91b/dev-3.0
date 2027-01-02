import { useSyncExternalStore } from "react";
import { parseUnsentKey, type UnsentEntry, type UnsentKey, type UnsentSend } from "../shared/unsent-text";
import { RPC_STATUS_EVENT } from "./diagnostics";
import { heartbeatClientId } from "./heartbeat-client";
import { api } from "./rpc";
import { noteDraftInput } from "./user-input-activity";
import { randomUUID } from "./uuid";

/**
 * This page's side of the unsent text on disk (decisions/2026/12/27/unsent-text-on-disk.md). A box says it changed;
 * its value is built and sent a moment later, never per key. A box nobody typed in here follows the other windows.
 * When two windows typed at once the newer text keeps the box and the other goes where its kind puts it (`setAside`).
 */

const PAUSE_MS = 300;
/** While the user types on without a pause. */
const MAX_WAIT_MS = 1_000;
const RETRY_MS = 5_000;
/** Text not on disk after this long counts as unsaved: a restart waits for it and the quit dialog says so. */
const LATE_MS = 3_000;

/** What a box's text becomes on disk; null: nothing to keep. */
type Build = () => unknown | Promise<unknown>;

export interface UnsentKind {
	/** The disk holds this now: at the page's start, or another window changed it. `leftover`: at the start. */
	adopt: (key: UnsentKey, value: unknown, leftover: boolean) => void;
	/** Another window's text that lost its box to a newer one: keep it where the user finds it. */
	setAside?: (key: UnsentKey, value: unknown) => Promise<void> | void;
}

interface Slot {
	rev: number;
	/** The value on disk as this page knows it, as JSON. */
	disk: string;
	build: Build;
	dirty: boolean;
	saving: Promise<void> | null;
	timer: ReturnType<typeof setTimeout> | null;
	dirtySince: number;
	editedAt: number;
	failed: boolean;
	sendId?: string;
	/** Another window's text took the box during that send. */
	held?: boolean;
	/** The newest change of the box dev3 told of while a save was still on its way to the disk. `own`: this page's send cut it. */
	missed?: { entry: UnsentEntry; own: boolean };
}

const slots = new Map<UnsentKey, Slot>();
const kinds = new Map<string, UnsentKind>();
/** What was read before its kind registered. */
const early = new Map<UnsentKey, { value: unknown; leftover: boolean }>();
const listeners = new Set<() => void>();
const adoptions = new Map<UnsentKey, number>();
const pageId = () => heartbeatClientId() ?? "page";

function changed(): void {
	for (const listener of listeners) {
		try {
			listener();
		} catch {
			/* a listener never breaks a box */
		}
	}
}

export function onUnsentTextChanged(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

function slotOf(key: UnsentKey): Slot {
	let slot = slots.get(key);
	if (!slot) slots.set(key, (slot = { rev: 0, disk: "null", build: () => null, dirty: false, saving: null, timer: null, dirtySince: 0, editedAt: 0, failed: false }));
	return slot;
}

export function registerUnsentKind(kind: string, handler: UnsentKind): void {
	// A second owner would silently take the first one's text.
	if (kinds.has(kind)) throw new Error(`Unsent text kind "${kind}" is taken`);
	kinds.set(kind, handler);
	for (const [key, { value, leftover }] of [...early]) {
		if (parseUnsentKey(key).kind !== kind) continue;
		early.delete(key);
		handler.adopt(key, value, leftover);
	}
}

function adopt(key: UnsentKey, value: unknown, leftover = false): void {
	const handler = kinds.get(parseUnsentKey(key).kind);
	if (!handler) return void early.set(key, { value, leftover });
	// Until the send is over dev3 would take our save for the sent words typed on, and cut them.
	const slot = slots.get(key);
	if (slot?.sendId) slot.held = true;
	handler.adopt(key, value, leftover);
	adoptions.set(key, (adoptions.get(key) ?? 0) + 1);
	changed();
}

/** How often another window changed this box. */
export const adoptionsOf = (key: UnsentKey): number => adoptions.get(key) ?? 0;

/** {@link adoptionsOf}, for a field that reads its text only as it mounts. */
export function useAdoptions(key: UnsentKey): number {
	return useSyncExternalStore(onUnsentTextChanged, () => adoptionsOf(key));
}

/** Whether any box of this chat holds something not sent: its message, the stash, a comment, a reply in a topic. */
export function hasUnsentText(chatKey: string): boolean {
	for (const [key, slot] of slots) if (parseUnsentKey(key).chatKey === chatKey && (slot.dirty || slot.saving || slot.disk !== "null")) return true;
	for (const key of early.keys()) if (parseUnsentKey(key).chatKey === chatKey) return true;
	return false;
}

/** The user changed this box. `now`: nothing is typed on after this (sent, cleared, set aside), so it is written at once. */
export function saveUnsent(key: UnsentKey, build: Build, now = false): void {
	const slot = slotOf(key);
	const at = Date.now();
	slot.build = build;
	slot.editedAt = at;
	if (!slot.dirty) slot.dirtySince = at;
	slot.dirty = true;
	noteDraftInput();
	schedule(key, slot, now ? 0 : Math.min(PAUSE_MS, Math.max(0, slot.dirtySince + MAX_WAIT_MS - at)));
	changed();
}

/** Nothing is left in this box. `after`: what must be on disk first, because the text went there. */
export function forgetUnsent(key: UnsentKey, after: () => null | Promise<null> = () => null): void {
	const slot = slots.get(key);
	if (!slot || (slot.disk === "null" && !slot.dirty && !slot.saving)) return;
	saveUnsent(key, after, true);
}

function schedule(key: UnsentKey, slot: Slot, ms: number): void {
	if (slot.timer) clearTimeout(slot.timer);
	slot.timer = null;
	if (ms === 0) return void save(key, slot);
	slot.timer = setTimeout(() => {
		slot.timer = null;
		void save(key, slot);
	}, ms);
}

function save(key: UnsentKey, slot: Slot): Promise<void> {
	if (slot.saving) return slot.saving;
	if (!slot.dirty || slot.held) return Promise.resolve();
	const run = write(key, slot)
		.then(() => { slot.failed = false; }, (error) => {
			if (!slot.failed) console.warn("[unsent-text] could not save", String((error as Error)?.message ?? error));
			slot.failed = true;
			slot.dirty = true;
		})
		.finally(() => {
			slot.saving = null;
			catchUp(slot);
			if (slot.dirty && !slot.timer) schedule(key, slot, slot.failed ? RETRY_MS : PAUSE_MS);
			changed();
		});
	slot.saving = run;
	return run;
}

const textOf = (value: unknown): string => String((value as { text?: unknown } | null)?.text ?? "");
const plain = (value: unknown): boolean => !!value && typeof value === "object" && !Object.values(value).some(Array.isArray) && "text" in value;

/** The value less the attachments in `lost`. */
function without<T>(value: T, lost: ReadonlySet<string>): T {
	if (!lost.size || !value || typeof value !== "object") return value;
	if (Array.isArray(value)) return value.filter((each) => !lost.has((each as { blob?: string } | null)?.blob ?? "")).map((each) => without(each, lost)) as T;
	return Object.fromEntries(Object.entries(value).map(([name, each]) => [name, without(each, lost)])) as T;
}

async function write(key: UnsentKey, slot: Slot): Promise<void> {
	/** Attachments nobody has any more: the words are kept without them. */
	const lost = new Set<string>();
	for (let attempt = 0; ; attempt++) {
		slot.dirty = false;
		const { editedAt, sendId } = slot;
		const value = without((await slot.build()) ?? null, lost);
		const json = JSON.stringify(value);
		if (json === slot.disk && !sendId) return;
		const saved = await api.request.saveUnsentText({ key, base: slot.rev, value, ...(sendId ? { sendId } : {}), idleMs: Math.max(0, Date.now() - editedAt), by: pageId() });
		if ("missing" in saved) {
			// Sent or dropped from another box meanwhile: they go up again.
			forgetStoredBlobs(saved.missing);
			if (attempt >= 1) for (const id of saved.missing) lost.add(id);
			if (attempt >= 5) throw new Error("attachments not kept");
			continue;
		}
		slot.rev = saved.rev;
		if (!("conflict" in saved)) {
			slot.disk = json;
			return;
		}
		slot.disk = JSON.stringify(saved.value);
		const setAside = kinds.get(parseUnsentKey(key).kind)?.setAside;
		// Cleared here, or typed here before the other window's: theirs is the newer text.
		if ((value === null || saved.older) && !slot.dirty) {
			if (value !== null && !(plain(value) && textOf(saved.value).includes(textOf(value)))) await setAside?.(key, value);
			if (!slot.dirty) return adopt(key, saved.value);
		} else if (!(plain(saved.value) && textOf(value).includes(textOf(saved.value)))) await setAside?.(key, saved.value);
		if (attempt >= 5) throw new Error("another window keeps changing this text");
	}
}

/** What goes with a send, so dev3 cuts these words from disk as it takes them. Ends with {@link settleOutgoing}. */
export function outgoing(key: UnsentKey, text: string): UnsentSend {
	const id = randomUUID();
	const slot = slotOf(key);
	slot.sendId = id;
	return { key, text, id, by: pageId(), base: slot.rev };
}

export async function sendingUnsent<T>(key: UnsentKey, text: string, send: (draft: UnsentSend) => Promise<T>): Promise<T> {
	try {
		return await send(outgoing(key, text));
	} finally {
		settleOutgoing(key);
	}
}

/** The send is over, either way: what the box holds from here is saved as it is. */
export function settleOutgoing(key: UnsentKey): void {
	const slot = slots.get(key);
	if (!slot) return;
	delete slot.sendId;
	if (!slot.held) return;
	slot.held = false;
	// Held boxes only: the others have a save coming, and one now would write sent words back before the caller cuts them.
	if (slot.dirty) schedule(key, slot, 0);
}

/** Writes a box that still waits for its pause. False when its text could not be saved. */
export async function flushUnsent(key: UnsentKey): Promise<boolean> {
	const slot = slots.get(key);
	if (slot?.saving) await slot.saving;
	if (slot?.held && slot.dirty) return false;
	if (!slot?.dirty || slot.failed) return !slot?.failed;
	if (slot.timer) clearTimeout(slot.timer);
	slot.timer = null;
	await save(key, slot);
	return !slot.failed;
}
export async function flushUnsentText(): Promise<void> {
	await Promise.all([...slots.keys()].map(flushUnsent));
}

/** Boxes whose text is not on disk and should be by now. */
export function unsavedKeys(now = Date.now()): UnsentKey[] {
	return [...slots].flatMap(([key, slot]) => (slot.failed || (slot.held && slot.dirty) || ((slot.dirty || slot.saving) && now - slot.dirtySince > LATE_MS) ? [key] : []));
}

// Attachments go up once, before the first value that names them.

/** Which id an attachment held in memory has on disk. */
const blobIds = new WeakMap<object, Promise<string>>();
let lostBlobs = new Set<string>();

function forgetStoredBlobs(ids: readonly string[]): void {
	for (const id of ids) lostBlobs.add(id);
}

export async function storeBlob(key: UnsentKey, held: object, data: string): Promise<string> {
	const known = blobIds.get(held);
	if (known) {
		const id = await known;
		if (!lostBlobs.has(id)) return id;
		lostBlobs.delete(id);
	}
	const sent = api.request.putUnsentAttachment({ key, data }).then(({ id }) => id);
	blobIds.set(held, sent);
	sent.catch(() => blobIds.delete(held));
	return sent;
}

export async function loadBlob(key: UnsentKey, id: string): Promise<string | null> {
	return (await api.request.readUnsentAttachment({ key, id })).data;
}

export function rememberBlob(held: object, id: string): void {
	blobIds.set(held, Promise.resolve(id));
}

// The page's start, and what other windows do.

function cutHere(slot: Slot, { rev, value }: UnsentEntry): void {
	if (rev > slot.rev) Object.assign(slot, { rev, disk: JSON.stringify(value) });
}

/** A save is over: what came meanwhile counts now, if it is newer than that save. */
function catchUp(slot: Slot): void {
	const { missed } = slot;
	delete slot.missed;
	if (!missed || missed.entry.rev <= slot.rev) return;
	if (missed.own) cutHere(slot, missed.entry);
	else take(missed.entry);
}

function take(entry: UnsentEntry): void {
	const slot = slotOf(entry.key);
	if (slot.saving) slot.missed = { entry, own: false };
	// Typed here and not saved yet: that save meets the other text as a conflict.
	if (slot.dirty || slot.saving) return;
	const json = JSON.stringify(entry.value);
	// New to this page, and no living page wrote it: a restart cut it off.
	const leftover = slot.rev === 0 && entry.open === false;
	slot.rev = entry.rev;
	if (json === slot.disk) return;
	slot.disk = json;
	adopt(entry.key, entry.value, leftover);
}

async function read(): Promise<void> {
	const { entries } = await api.request.listUnsentText({});
	for (const entry of entries) take(entry);
	const kept = new Set(entries.map((entry) => entry.key));
	for (const [key, slot] of slots) if (!kept.has(key) && slot.disk !== "null") take({ key, rev: slot.rev, value: null });
}

/** Reads what was typed before this page, and keeps the page's boxes saved. Resolves once the boxes can show it. */
export function startUnsentText(): Promise<void> {
	window.addEventListener("rpc:unsentTextChanged", (event) => {
		const { by, ...entry } = (event as CustomEvent<UnsentEntry & { by: string }>).detail;
		// This page's own change: the box already shows what it should.
		if (by === pageId()) {
			const slot = slotOf(entry.key);
			if (slot.saving) slot.missed = { entry, own: true };
			else cutHere(slot, entry);
		} else take(entry);
	});
	window.addEventListener("rpc:unsentTextForgotten", (event) => {
		const { owner } = (event as CustomEvent<{ owner: string }>).detail;
		for (const [key, slot] of [...slots]) {
			if (parseUnsentKey(key).owner !== owner) continue;
			if (slot.timer) clearTimeout(slot.timer);
			slots.delete(key);
			adopt(key, null);
		}
	});
	// A push sent while the connection was down never comes again.
	window.addEventListener(RPC_STATUS_EVENT, (event) => {
		if ((event as CustomEvent<{ state: string }>).detail?.state === "connected") void read().catch(() => {});
	});
	// ⌘Q, a click on Quit, another app in front: the last words are on disk before any of them ends the page.
	const flush = () => void flushUnsentText();
	window.addEventListener("keydown", (event) => { if (event.metaKey || event.ctrlKey) flush(); }, { capture: true, passive: true });
	window.addEventListener("pointerdown", flush, { capture: true, passive: true });
	window.addEventListener("blur", flush);
	window.addEventListener("pagehide", flush);
	document.addEventListener("visibilitychange", flush);
	return read();
}

/** Tests only. */
export function _resetUnsentText(): void {
	for (const slot of slots.values()) if (slot.timer) clearTimeout(slot.timer);
	slots.clear();
	early.clear();
	adoptions.clear();
	listeners.clear();
	lostBlobs = new Set();
}
