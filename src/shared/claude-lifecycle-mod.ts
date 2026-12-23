/**
 * The part of dev3's Claude mod (`claude-mod.ts`) that watches the session in shadow mode, as source: functions for the
 * top of the module, where Claude insists `$` stays, a line for its start, and `on` lines for its `register`. It needs the
 * module's `cli`.
 *
 * It only observes: each hook answers `next(e)`, nothing waits for a report, and text fields are never read. It avoids
 * `agent.spawn` and `agent.report`, which can refuse or take: a subagent's boundaries are its `turn.*` events.
 */
import { CLAUDE_LIFECYCLE_BATCH_LIMIT } from "./claude-lifecycle";

/** How often waiting events are sent. An idle session looks and starts nothing. */
export const CLAUDE_LIFECYCLE_SEND_MS = 500;

export const CLAUDE_LIFECYCLE_MOD_TOP = `
// Session events for dev3 to compare with its hooks: words from a fixed list and times, no text.
const watch = { loadedAt: Date.now(), on: false, sessionId: null, closedAt: 0, count: 0, lost: 0, failures: 0, retryAt: 0, sending: false, pending: [], ordinals: new Map(), lastOrdinal: 0 };
const ordinal = (id) => {
	if (!watch.ordinals.has(id)) {
		if (watch.ordinals.size >= 500) watch.ordinals.delete(watch.ordinals.keys().next().value);
		watch.ordinals.set(id, ++watch.lastOrdinal);
	}
	return watch.ordinals.get(id);
};
const note = (kind, fields) => {
	if (!watch.on) return;
	watch.pending.push({ sessionId: watch.sessionId, event: { n: ++watch.count, at: Date.now(), kind, ...fields } });
	if (watch.pending.length > ${CLAUDE_LIFECYCLE_BATCH_LIMIT * 2}) {
		watch.pending.shift();
		watch.lost++;
	}
};
const loopOf = (e) => (e.agentId === undefined ? {} : { agent: ordinal(e.agentId) });
// Events between two conversations wait for the next one's id.
const conversation = (sessionId) => {
	watch.sessionId = sessionId;
	watch.closedAt = 0;
	for (const entry of watch.pending) if (!entry.sessionId) entry.sessionId = sessionId;
	note("open");
};
const sendEvents = async ($) => {
	// No session.load said which conversation came next: by now Claude has settled on one.
	if (watch.on && !watch.sessionId && watch.closedAt && Date.now() - watch.closedAt > 2000) {
		watch.closedAt = 0;
		conversation(await $.session.id());
	}
	const sessionId = watch.pending.length > 0 ? watch.pending[0].sessionId : null;
	if (!sessionId || watch.sending || Date.now() < watch.retryAt) return;
	watch.sending = true;
	const other = watch.pending.findIndex((entry) => entry.sessionId !== sessionId);
	const batch = watch.pending.slice(0, Math.min(${CLAUDE_LIFECYCLE_BATCH_LIMIT}, other < 0 ? watch.pending.length : other));
	const answer = await cli($, { op: "lifecycle", sessionId, loadedAt: watch.loadedAt, lost: watch.lost, events: batch.map((entry) => entry.event) }).catch(() => null);
	watch.sending = false;
	if (answer && answer.off) {
		watch.on = false;
		watch.pending = [];
	} else if (answer && answer.ok) {
		watch.failures = 0;
		watch.pending = watch.pending.filter((entry) => !batch.includes(entry));
	} else watch.retryAt = Date.now() + Math.min(60000, 500 * 2 ** ++watch.failures);
};
const startWatching = async ($) => {
	// A launch prompt can start its turn before the id is here: such events wait for it.
	watch.on = true;
	$.clock.every(${CLAUDE_LIFECYCLE_SEND_MS}, () => { void sendEvents($); });
	conversation(await $.session.id());
};
`;

/** For the module's one `session.start` hook, with a person at the prompt: Claude refuses a second hook on an event. */
export const CLAUDE_LIFECYCLE_MOD_START = "void startWatching($).catch(() => {});";

export const CLAUDE_LIFECYCLE_MOD_HOOKS = `
	on("session.state", ($, e, next) => {
		note("state", { status: e.status, ...(e.waitingFor ? { waitingFor: e.waitingFor } : {}) });
		return next(e);
	});
	on("turn.start", ($, e, next) => {
		note("turn-start", { turn: ordinal(e.turnId), ...loopOf(e) });
		return next(e);
	});
	on("turn.complete", ($, e, next) => {
		note("turn-end", { turn: ordinal(e.turnId), ...loopOf(e), reason: e.reason });
		return next(e);
	});
	on("session.stop", ($, e, next) => {
		note("stop", { running: e.isTurnRunning });
		return next(e);
	});
	// /clear and /resume swap the conversation under a running process, with no session.start.
	on("session.end", ($, e, next) => {
		note("close");
		watch.sessionId = null;
		watch.closedAt = Date.now();
		return next(e);
	});
	on("session.load", async ($, e, next) => {
		const before = watch.sessionId;
		let bound = null;
		try {
			const loaded = await next(e);
			bound = loaded.id || null;
			return loaded;
		} finally {
			if (watch.on && bound && bound !== watch.sessionId) conversation(bound);
			else if (watch.on && !watch.sessionId && before) conversation(before);
		}
	});
`;
