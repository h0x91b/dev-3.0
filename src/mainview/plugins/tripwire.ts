/**
 * Which extension's code runs right now, written down before it starts and wiped right after. A window that a loop
 * froze never wipes its note, so the next window to load knows whom to leave off. Local storage, because nothing
 * else survives a page that hangs in the same task it wrote in (tried on WKWebView).
 */

const NOTE_PREFIX = "dev3-extension-running:";
const FROZE_KEY = "dev3-extensions-froze";
/** A younger note may belong to a window that is merely busy. */
const FROZEN_AFTER_MS = 5_000;

export interface FrozenMark {
	/** The code that froze the window; other code of the same extension gets a new chance. */
	codeHash: string;
	/** What it was doing, e.g. `loading` or an item id. */
	doing: string;
}

interface Note extends FrozenMark {
	id: string;
	at: number;
}

// One key per window: a healthy window must not wipe the note of a frozen one.
const noteKey = `${NOTE_PREFIX}${Math.random().toString(36).slice(2)}`;
let wipeTimer: ReturnType<typeof setTimeout> | null = null;

function readJson(key: string): unknown {
	try {
		return JSON.parse(localStorage.getItem(key) ?? "null");
	} catch {
		return null;
	}
}

function writeNote(note: Note): void {
	try {
		localStorage.setItem(noteKey, JSON.stringify(note));
	} catch {
		/* no storage: a freeze is not attributed, nothing else changes */
	}
}

export function noteFinished(): void {
	if (wipeTimer) clearTimeout(wipeTimer);
	wipeTimer = null;
	try {
		localStorage.removeItem(noteKey);
	} catch {
		/* no storage */
	}
}

/** Notes code about to run in this task. A page that gets to its next task is not frozen, so that wipes the note too. */
export function noteRunning(id: string, codeHash: string, doing: string): void {
	writeNote({ id, codeHash, doing, at: Date.now() });
	wipeTimer ??= setTimeout(noteFinished, 0);
}

/** Notes code that starts in a later task, a module import: the note stays until `noteFinished`. */
export function noteStarting(id: string, codeHash: string, doing: string): void {
	noteFinished();
	writeNote({ id, codeHash, doing, at: Date.now() });
}

export function frozenExtensions(): Record<string, FrozenMark> {
	const raw = readJson(FROZE_KEY);
	return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, FrozenMark>) : {};
}

function writeFrozen(marks: Record<string, FrozenMark>): void {
	try {
		if (Object.keys(marks).length > 0) localStorage.setItem(FROZE_KEY, JSON.stringify(marks));
		else localStorage.removeItem(FROZE_KEY);
	} catch {
		/* no storage */
	}
}

/** Turns the notes that frozen windows left behind into marks. */
export function collectFrozen(now = Date.now()): void {
	try {
		const marks = frozenExtensions();
		let found = false;
		for (const key of Object.keys(localStorage)) {
			if (!key.startsWith(NOTE_PREFIX) || key === noteKey) continue;
			const note = readJson(key) as Note | null;
			if (note && typeof note.at === "number" && now - note.at < FROZEN_AFTER_MS) continue;
			localStorage.removeItem(key);
			if (typeof note?.id !== "string") continue;
			marks[note.id] = { codeHash: note.codeHash, doing: note.doing };
			found = true;
		}
		if (found) writeFrozen(marks);
	} catch {
		/* no storage */
	}
}

export function forgetFrozen(id: string): void {
	const marks = frozenExtensions();
	if (!marks[id]) return;
	delete marks[id];
	writeFrozen(marks);
}
