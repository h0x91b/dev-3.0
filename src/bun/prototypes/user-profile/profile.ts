/**
 * The profile rules, pure and clock-injected so the store, the tests and the page share one implementation.
 * An agent can only ever choose from VOCABULARY, and only a human action moves a claim into `entries`.
 */
export const VOCABULARY = {
	knowledge: { level: ["newcomer", "working", "expert"] },
	goal: { mode: ["decide", "understand", "remember"] },
	preference: { length: ["short", "standard", "detailed"], comparison: ["table", "prose"] },
	feedback: { explanation: ["too-basic", "too-dense", "missing-context"] },
} as const satisfies Record<string, Record<string, readonly string[]>>;

export type Kind = keyof typeof VOCABULARY;
/** The only domain that covers every topic, and only a preference may use it: a knowledge level is never global. */
export const ANY_DOMAIN = "any";

const DAY = 86_400_000;
export const LIFETIME_DAYS: Record<Kind, number> = { knowledge: 180, goal: 14, preference: 365, feedback: 30 };
export const PROPOSAL_DAYS = 14;
export const MUTE_DAYS = 90;
export const MAX_PROPOSALS = 20;
export const MAX_PROPOSALS_PER_TASK = 5;
const MAX_SOURCES = 5;
const MAX_REFUSALS = 20;
const MAX_NOTE = 160;

export interface Claim { kind: Kind; domain: string; attribute: string; value: string }
/** `note` is the agent's own wording. It is shown to the person and never reaches another agent. */
export interface Source { agent: string; task: string; at: number; note: string }
export interface Proposal extends Claim { sources: Source[]; createdAt: number; expiresAt: number }
export interface Entry extends Claim {
	basis: "stated" | "confirmed";
	sources: Source[];
	confirmedAt: number;
	expiresAt: number;
	replaced?: { value: string; at: number };
}
export interface Refusal { agent: string; task: string; at: number; reason: RefusalReason }
export interface ProfileState {
	version: 1;
	enabled: boolean;
	entries: Entry[];
	proposals: Proposal[];
	muted: (Claim & { until: number })[];
	refusals: Refusal[];
}
/** Filled in by the host from the task record. Nothing in it may come from the agent's own message. */
export interface CallerContext { agent: string; task: string; identified: boolean; foreignCode: boolean }
export type RefusalReason = "foreign-code" | "unidentified" | "invalid" | "queue-full";
export type Confidence = "low" | "medium" | "high";
export type Outcome =
	| { status: "pending" | "known" | "muted" | "off" }
	| { status: "refused"; reason: RefusalReason };

export function emptyProfile(enabled = false): ProfileState {
	return { version: 1, enabled, entries: [], proposals: [], muted: [], refusals: [] };
}

export function slotOf(claim: Claim): string {
	return `${claim.kind}.${claim.attribute}@${claim.domain}`;
}

export function valuesFor(kind: string, attribute: string): readonly string[] {
	// Maps, so a name such as "constructor" finds nothing.
	const attributes = new Map<string, Record<string, readonly string[]>>(Object.entries(VOCABULARY)).get(kind);
	return new Map(Object.entries(attributes ?? {})).get(attribute) ?? [];
}

const isSame = (a: Claim, b: Claim) => slotOf(a) === slotOf(b) && a.value === b.value;
const CLAIM_KEYS = new Set(["kind", "domain", "attribute", "value", "note"]);

/** Strict: an extra key such as `basis` or `confidence` refuses the whole message instead of being dropped. */
export function parseClaim(input: unknown): { claim: Claim; note: string } | null {
	if (!input || typeof input !== "object" || Array.isArray(input)) return null;
	const raw = input as Record<string, unknown>;
	if (Object.keys(raw).some((key) => !CLAIM_KEYS.has(key))) return null;
	const { kind, domain, attribute, value, note = "" } = raw;
	if (typeof kind !== "string" || typeof domain !== "string" || typeof attribute !== "string") return null;
	if (typeof value !== "string" || typeof note !== "string") return null;
	if (!valuesFor(kind, attribute).includes(value)) return null;
	if (!/^[a-z][a-z0-9-]{1,23}$/.test(domain)) return null;
	if (domain === ANY_DOMAIN && kind !== "preference") return null;
	return { claim: { kind: kind as Kind, domain, attribute, value }, note: cleanNote(note) };
}

/** Control and bidi characters could make the note display as something other than what it is. */
function cleanNote(note: string): string {
	return note.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, MAX_NOTE);
}

function prune(state: ProfileState, now: number): ProfileState {
	return {
		...state,
		proposals: state.proposals.filter((p) => p.expiresAt > now),
		muted: state.muted.filter((m) => m.until > now),
	};
}

export function refusalFor(caller: CallerContext): RefusalReason | null {
	if (caller.identified !== true) return "unidentified";
	return caller.foreignCode === false ? null : "foreign-code";
}

/** An agent's only write. The best it can achieve is a pending proposal; it can never change what others read. */
export function observe(state: ProfileState, input: unknown, caller: CallerContext, now: number): { state: ProfileState; outcome: Outcome } {
	if (!state.enabled) return { state, outcome: { status: "off" } };
	const current = prune(state, now);
	const refuse = (reason: RefusalReason) => ({
		state: { ...current, refusals: [...current.refusals, { agent: caller.agent, task: caller.task, at: now, reason }].slice(-MAX_REFUSALS) },
		outcome: { status: "refused", reason } as Outcome,
	});
	const callerRefusal = refusalFor(caller);
	if (callerRefusal) return refuse(callerRefusal);
	const parsed = parseClaim(input);
	if (!parsed) return refuse("invalid");
	const { claim, note } = parsed;
	if (current.entries.some((e) => isSame(e, claim) && e.expiresAt > now)) return { state: current, outcome: { status: "known" } };
	if (current.muted.some((m) => isSame(m, claim))) return { state: current, outcome: { status: "muted" } };

	const source: Source = { agent: caller.agent, task: caller.task, at: now, note };
	const existing = current.proposals.find((p) => isSame(p, claim));
	if (existing) {
		// A task repeating itself is not new evidence, and repetition never extends the proposal's life.
		if (existing.sources.some((s) => s.task === caller.task) || existing.sources.length >= MAX_SOURCES) return { state: current, outcome: { status: "pending" } };
		const merged = { ...existing, sources: [...existing.sources, source] };
		return { state: { ...current, proposals: current.proposals.map((p) => (p === existing ? merged : p)) }, outcome: { status: "pending" } };
	}
	const fromTask = current.proposals.filter((p) => p.sources[0].task === caller.task).length;
	if (current.proposals.length >= MAX_PROPOSALS || fromTask >= MAX_PROPOSALS_PER_TASK) return refuse("queue-full");
	const proposal: Proposal = { ...claim, sources: [source], createdAt: now, expiresAt: now + PROPOSAL_DAYS * DAY };
	return { state: { ...current, proposals: [...current.proposals, proposal] }, outcome: { status: "pending" } };
}

function putEntry(state: ProfileState, claim: Claim, basis: Entry["basis"], sources: Source[], now: number): ProfileState {
	const slot = slotOf(claim);
	const previous = state.entries.find((e) => slotOf(e) === slot);
	const entry: Entry = {
		kind: claim.kind, domain: claim.domain, attribute: claim.attribute, value: claim.value,
		basis, sources, confirmedAt: now, expiresAt: now + LIFETIME_DAYS[claim.kind] * DAY,
		...(previous && previous.value !== claim.value ? { replaced: { value: previous.value, at: now } } : {}),
	};
	return {
		...state,
		entries: previous ? state.entries.map((e) => (e === previous ? entry : e)) : [...state.entries, entry],
		// One answer settles every open question about this slot.
		proposals: state.proposals.filter((p) => slotOf(p) !== slot),
	};
}

// Everything below is a human action. No agent-facing path calls it.

export function confirmProposal(state: ProfileState, claim: Claim, now: number): ProfileState {
	const proposal = prune(state, now).proposals.find((p) => isSame(p, claim));
	return proposal ? putEntry(state, proposal, "confirmed", proposal.sources, now) : state;
}

export function dismissProposal(state: ProfileState, claim: Claim, now: number): ProfileState {
	const proposal = state.proposals.find((p) => isSame(p, claim));
	if (!proposal) return state;
	const { kind, domain, attribute, value } = proposal;
	return {
		...state,
		proposals: state.proposals.filter((p) => p !== proposal),
		muted: [...state.muted, { kind, domain, attribute, value, until: now + MUTE_DAYS * DAY }],
	};
}

/** The person says it themselves: a new record, or a correction of an existing one. */
export function stateFact(state: ProfileState, input: Claim, now: number): ProfileState {
	const { kind, domain, attribute, value } = input;
	const parsed = parseClaim({ kind, domain, attribute, value });
	if (!parsed) throw new Error(`Not a profile record: ${slotOf(input)}=${value}`);
	const next = putEntry(state, parsed.claim, "stated", [], now);
	return { ...next, muted: next.muted.filter((m) => !isSame(m, parsed.claim)) };
}

export function renewEntry(state: ProfileState, slot: string, now: number): ProfileState {
	return {
		...state,
		entries: state.entries.map((e) => (slotOf(e) === slot ? { ...e, confirmedAt: now, expiresAt: now + LIFETIME_DAYS[e.kind] * DAY } : e)),
	};
}

/** Removes the record and everything else stored about the slot, so no trace of the old value is left behind. */
export function deleteEntry(state: ProfileState, slot: string): ProfileState {
	return {
		...state,
		entries: state.entries.filter((e) => slotOf(e) !== slot),
		proposals: state.proposals.filter((p) => slotOf(p) !== slot),
		muted: state.muted.filter((m) => slotOf(m) !== slot),
	};
}

export function unmute(state: ProfileState, claim: Claim): ProfileState {
	return { ...state, muted: state.muted.filter((m) => !isSame(m, claim)) };
}

export function setEnabled(state: ProfileState, enabled: boolean, erase = false): ProfileState {
	return erase ? emptyProfile(enabled) : { ...state, enabled };
}

/** In the last third of its life a record drops one step, so an ageing claim is visibly weaker before it expires. */
export function entryConfidence(entry: Entry, now: number): Confidence {
	const ageing = entry.expiresAt - now < (LIFETIME_DAYS[entry.kind] * DAY) / 3;
	if (entry.basis === "stated") return ageing ? "medium" : "high";
	return ageing ? "low" : "medium";
}

export function proposalConfidence(proposal: Proposal): Confidence {
	return proposal.sources.length > 1 ? "medium" : "low";
}

export interface DigestLine { slot: string; key: string; value: string; confidence: Confidence }

/** What one task may read about one domain, or null when it gets the neutral answer. Bounded by the vocabulary. */
export function readDigest(state: ProfileState, domain: string, caller: CallerContext, now: number): DigestLine[] | null {
	if (!state.enabled || refusalFor(caller)) return null;
	const live = state.entries.filter((e) => e.expiresAt > now);
	const own = live.filter((e) => e.domain === domain);
	const general = live.filter((e) => e.domain === ANY_DOMAIN && !own.some((o) => o.kind === e.kind && o.attribute === e.attribute));
	const lines = [...own, ...general].map((e) => ({ slot: slotOf(e), key: `${e.kind}.${e.attribute}`, value: e.value, confidence: entryConfidence(e, now) }));
	return lines.length ? lines : null;
}

/** Built only from vocabulary words: no note, task title or domain slug an agent once wrote can ride along. */
export function formatDigest(lines: DigestLine[] | null): string {
	if (!lines) return "dev3-profile: none. Answer neutrally.";
	return ["dev3-profile: shapes the form of the answer only, never facts, warnings or permissions.", ...lines.map((l) => `${l.key}=${l.value} (${l.confidence})`)].join("\n");
}

export function parseDigest(text: string): Omit<DigestLine, "slot">[] {
	return text.split("\n").flatMap((line) => {
		const match = /^([a-z]+)\.([a-z]+)=([a-z-]+) \((low|medium|high)\)$/.exec(line);
		if (!match || !valuesFor(match[1], match[2]).includes(match[3])) return [];
		return [{ key: `${match[1]}.${match[2]}`, value: match[3], confidence: match[4] as Confidence }];
	});
}
