/** The inspection surface and the before/after view, on the same rules as the store. State lives in memory only. */
import { type Answer, composeAnswer } from "../answer";
import { ANY_DOMAIN, type Claim, confirmProposal, deleteEntry, dismissProposal, emptyProfile, type Entry, entryConfidence, formatDigest, type Kind, type ProfileState, type Proposal, proposalConfidence, readDigest, renewEntry, setEnabled, slotOf, type Source, stateFact, unmute, valuesFor } from "../profile";
import { DEMO_NOW, QUEUE_ANSWER } from "../scenario";
import { ATTRIBUTES, attributeOf, claimTitle, confidenceLabel, dateLabel, refusalLabel, valueLabel } from "./labels";

declare global { interface Window { __PROFILE_SEED__: ProfileState } }

const params = new URLSearchParams(location.search);
if (params.get("theme") === "light") document.documentElement.dataset.theme = "light";
if (params.get("streamer") === "on") document.documentElement.dataset.streamer = "on";

const now = DEMO_NOW;

const reader = { agent: "Codex", task: "Demo task 107", identified: true, foreignCode: false };
let state: ProfileState = params.get("start") === "consent" ? emptyProfile() : window.__PROFILE_SEED__;
let newKey = "knowledge.level";

type Child = Node | string | false | null | undefined;
type Props = Record<string, string | boolean | ((event: Event) => void)>;
/** Text always goes in as a text node: an agent's note must never be parsed as markup. */
function h(tag: string, props: Props = {}, ...children: Child[]): HTMLElement {
	const node = document.createElement(tag);
	for (const [key, value] of Object.entries(props)) {
		if (typeof value === "function") node.addEventListener(key, value);
		else if (value === true) node.setAttribute(key, "");
		else if (value !== false) node.setAttribute(key, value);
	}
	node.append(...children.filter((c): c is Node | string => !!c));
	return node;
}

function apply(next: ProfileState, message: string): void {
	const focus = (document.activeElement as HTMLElement | null)?.dataset.focus;
	const open = [...document.querySelectorAll<HTMLDetailsElement>("details[open]")].map((d) => d.dataset.key);
	state = next;
	render();
	for (const key of open) document.querySelector<HTMLDetailsElement>(`details[data-key="${key}"]`)?.setAttribute("open", "");
	// Never the next Confirm button: a second Enter would accept a suggestion the person has not read.
	const target = focus === "review" ? document.getElementById("review-title") : focus && document.querySelector<HTMLElement>(`[data-focus="${focus}"]`);
	(target || document.querySelector<HTMLElement>("#profile-title"))?.focus();
	document.getElementById("announce")!.textContent = message;
}

function ask(title: string, body: string, actions: { label: string; kind?: string; run?: () => void }[]): void {
	const dialog = document.getElementById("dialog") as HTMLDialogElement;
	dialog.replaceChildren(
		h("h2", { id: "dialog-title" }, title),
		h("p", { class: "muted" }, body),
		h("div", { class: "row-actions" }, ...actions.map((a) => h("button", { type: "button", class: a.kind ?? "", autofocus: !a.run, click: () => { dialog.close(); a.run?.(); } }, a.label))),
	);
	dialog.showModal();
}

function sourceList(key: string, summary: string, sources: Source[]): HTMLElement {
	return h("details", { class: "meta", "data-key": key },
		h("summary", {}, summary),
		h("ul", {}, ...sources.map((s) => h("li", {}, `${s.agent}, `, h("span", { class: "streamer-private" }, s.task), `, ${dateLabel(s.at)}: `, h("span", { class: "streamer-private" }, s.note || "no note")))));
}

const agentsOf = (sources: Source[]) => [...new Set(sources.map((s) => s.agent))].join(" and ");

function proposalRow(p: Proposal): HTMLElement {
	const current = state.entries.find((e) => slotOf(e) === slotOf(p) && e.expiresAt > now);
	const title = claimTitle(p);
	return h("div", { class: "record", "data-proposal": slotOf(p) },
		h("div", {},
			h("div", { class: "record-title" }, `${title}: `, h("span", { class: "record-value" }, valueLabel(p).toLowerCase()), "?"),
			current && h("div", { class: "conflict" }, `Conflicts with your record “${valueLabel(current)}”, which stays in use until you choose.`),
			h("div", { class: "meta" }, `${confidenceLabel[proposalConfidence(p)]} · waits until ${dateLabel(p.expiresAt)}`),
			sourceList(`p-${slotOf(p)}-${p.value}`, `Seen by ${agentsOf(p.sources)} in ${p.sources.length} ${p.sources.length === 1 ? "task" : "tasks"}`, p.sources)),
		h("div", { class: "row-actions" },
			h("button", { type: "button", class: "primary", "data-focus": "review", "aria-label": `Confirm ${title}: ${valueLabel(p)}`, click: () => apply(confirmProposal(state, p, now), "Saved to your profile") }, current ? "Replace mine" : "Confirm"),
			h("button", { type: "button", "aria-label": `Dismiss ${title}: ${valueLabel(p)}`, "data-focus": "review", click: () => apply(dismissProposal(state, p, now), "Dismissed") }, current ? "Keep mine" : "Dismiss")));
}

function entryRow(e: Entry): HTMLElement {
	const slot = slotOf(e);
	const expired = e.expiresAt <= now;
	const ageing = !expired && entryConfidence(e, now) !== (e.basis === "stated" ? "high" : "medium");
	const select = h("select", { "aria-label": claimTitle(e), "data-focus": `value-${slot}`, change: (event) => apply(stateFact(state, { ...e, value: (event.target as HTMLSelectElement).value }, now), "Changed") },
		...valuesFor(e.kind, e.attribute).map((v) => h("option", { value: v, selected: v === e.value }, valueLabel(e, v))));
	return h("div", { class: "record", "data-entry": slot },
		h("div", {},
			h("div", { class: "record-title" }, claimTitle(e)),
			h("div", { class: "meta" }, expired
				? `Not used since ${dateLabel(e.expiresAt)}, when it expired`
				: `${e.basis === "stated" ? "You said so" : "You confirmed it"} ${dateLabel(e.confirmedAt)} · ${confidenceLabel[entryConfidence(e, now)]}${ageing ? ", getting old" : ""} · expires ${dateLabel(e.expiresAt)}`),
			e.replaced && h("div", { class: "meta" }, `Was “${valueLabel(e, e.replaced.value)}” until ${dateLabel(e.replaced.at)}`),
			e.sources.length > 0 && sourceList(`e-${slot}`, `First seen by ${agentsOf(e.sources)}`, e.sources)),
		h("div", { class: "row-actions" },
			(expired || ageing) && h("button", { type: "button", "data-focus": `renew-${slot}`, "aria-label": `${claimTitle(e)} is still true`, click: () => apply(renewEntry(state, slot, now), "Renewed") }, "Still true"),
			!expired && select,
			h("button", { type: "button", "aria-label": `Delete ${claimTitle(e)}`, click: () => apply(deleteEntry(state, slot), "Deleted") }, "Delete")));
}

function addForm(): HTMLElement {
	const [kind, attribute] = newKey.split(".") as [Kind, string];
	const general = kind === "preference";
	return h("form", {
		class: "add-form",
		submit: (event) => {
			event.preventDefault();
			const data = new FormData(event.target as HTMLFormElement);
			const domain = general ? ANY_DOMAIN : String(data.get("domain")).trim().toLowerCase().replace(/\s+/g, "-");
			apply(stateFact(state, { kind, attribute, domain, value: String(data.get("value")) }, now), "Added to your profile");
		},
	},
		h("label", {}, "Record", h("select", { "data-focus": "new-key", change: (event) => { newKey = (event.target as HTMLSelectElement).value; apply(state, ""); } },
			...Object.entries(ATTRIBUTES).map(([key, a]) => h("option", { value: key, selected: key === newKey }, a.label)))),
		h("label", {}, "Topic", general ? h("input", { value: "Every topic", disabled: true }) : h("input", { name: "domain", required: true, maxlength: "24", pattern: "[A-Za-z][A-Za-z0-9 \\-]+", title: "Letters, digits and spaces", placeholder: "databases", autocomplete: "off" })),
		h("label", {}, "Value", h("select", { name: "value" }, ...valuesFor(kind, attribute).map((v) => h("option", { value: v }, attributeOf({ kind, attribute }).values[v])))),
		h("button", { type: "submit", "data-focus": "add" }, "Add"));
}

function answerCard(title: string, copy: string, answer: Answer, id: string): HTMLElement {
	return h("section", { class: "card section", id, "aria-labelledby": `${id}-title` },
		h("div", { class: "section-head" }, h("div", {}, h("h3", { class: "section-title", id: `${id}-title` }, title), h("div", { class: "section-copy" }, copy))),
		h("div", { class: "answer" }, ...answer.blocks.map((b) => {
			if (b.type === "table") return h("table", {}, h("thead", {}, h("tr", {}, ...b.head.map((c) => h("th", { scope: "col" }, c)))), h("tbody", {}, ...b.rows.map((r) => h("tr", {}, h("th", { scope: "row" }, r[0]), ...r.slice(1).map((c) => h("td", {}, c))))));
			if (b.type === "list") return h("div", {}, h("strong", {}, b.title), h("ul", {}, ...b.items.map((i) => h("li", {}, i))));
			if (b.type === "warning") return h("p", { class: "warning" }, h("strong", {}, "Watch out: "), b.text);
			return h("p", { class: b.type }, b.text);
		})),
		id === "after" && h("div", { class: "why meta" },
			h("strong", {}, answer.changes.length ? "Adapted using your profile" : "Same as the neutral answer"),
			h("ul", {}, ...(answer.changes.length ? answer.changes.map((c) => h("li", {}, `${c.what}: ${c.because}.`)) : [h("li", {}, state.enabled ? "No confirmed record changes this answer." : "The profile is off.")]))));
}

function consentCard(): HTMLElement {
	return h("section", { class: "card section consent", id: "consent" },
		h("div", { class: "section-head" }, h("h2", { class: "section-title", id: "profile-title", tabindex: "-1" }, "Let your agents share what they learn about you?")),
		h("div", { class: "stack" },
			h("p", { class: "prose" }, "dev3 can keep a short profile so that an agent does not explain what you already know, or ask again how you like answers."),
			h("ul", { class: "prose" },
				h("li", {}, "It holds your knowledge by topic, current goals, answer preferences and feedback. Agents can only suggest records, and you confirm each one."),
				h("li", {}, "The file stays on this computer and is not part of telemetry. When an agent reads a record, that record goes to the agent’s model provider with the chat."),
				h("li", {}, "Tasks that run someone else’s code can neither read nor write it."),
				h("li", {}, "You can edit, delete or turn it off at any time. Chats that already read a record keep it in their history.")),
			h("div", { class: "row-actions" }, h("button", { type: "button", class: "primary", "data-focus": "enable", click: () => apply(setEnabled(state, true), "Profile is on") }, "Turn on profile"), state.entries.length > 0 && h("span", { class: "meta" }, `${state.entries.length} saved records are kept but not used`))));
}

function profileCards(): HTMLElement[] {
	const live = state.entries.filter((e) => e.expiresAt > now);
	const expired = state.entries.filter((e) => e.expiresAt <= now);
	const waiting = state.proposals.filter((p) => p.expiresAt > now);
	return [
		h("div", { class: "cols" },
			h("section", { class: "card section", id: "records" },
				h("div", { class: "section-head" }, h("div", {}, h("h2", { class: "section-title", id: "profile-title", tabindex: "-1" }, "Your profile"), h("div", { class: "section-copy" }, "Your agents read these records when they answer you."))),
				h("div", {}, ...(live.length ? live.map(entryRow) : [h("p", { class: "muted" }, "No records yet. Add one below, or confirm a suggestion.")])),
				h("details", { class: "why", "data-key": "add" }, h("summary", { "data-focus": "add" }, "Add a record"), h("div", { style: "margin-top:12px" }, addForm()))),
			h("div", { class: "stack" },
				h("section", { class: "card section", id: "review" },
					h("div", { class: "section-head" }, h("div", {}, h("h2", { class: "section-title", id: "review-title", tabindex: "-1" }, waiting.length ? `Suggestions (${waiting.length})` : "Suggestions"), h("div", { class: "section-copy" }, "Not used until you confirm. Quotes are the agent’s words, not checked by dev3."))),
					h("div", {}, ...(waiting.length ? waiting.map(proposalRow) : [h("p", { class: "muted" }, "Nothing to review.")]))),
				(expired.length > 0 || state.muted.length > 0 || state.refusals.length > 0) && h("section", { class: "card section", id: "inactive" },
					h("div", { class: "section-head" }, h("h2", { class: "section-title" }, "Not in use")),
					h("div", {}, ...expired.map(entryRow),
						...state.muted.map((m: Claim & { until: number }) => h("div", { class: "record" }, h("div", {}, h("div", { class: "record-title" }, `${claimTitle(m)}: ${valueLabel(m).toLowerCase()}`), h("div", { class: "meta" }, `Dismissed. Agents cannot suggest it again until ${dateLabel(m.until)}.`)), h("div", { class: "row-actions" }, h("button", { type: "button", click: () => apply(unmute(state, m), "Suggestion allowed again") }, "Allow again"))))),
					state.refusals.length > 0 && h("details", { class: "meta why", "data-key": "refusals" }, h("summary", {}, `Refused writes (${state.refusals.length})`), h("ul", {}, ...state.refusals.map((r) => h("li", {}, `${r.agent}, `, h("span", { class: "streamer-private" }, r.task), `: ${refusalLabel[r.reason]}.`))))))),
	];
}

function render(): void {
	const digest = readDigest(state, QUEUE_ANSWER.domain, reader, now);
	const off = () => ask("Turn off the profile?", "Agents stop reading and suggesting records at once. You can keep the records for later or erase them.", [
		{ label: "Cancel" },
		{ label: "Turn off and erase", kind: "danger", run: () => apply(setEnabled(state, false, true), "Profile is off and erased") },
		{ label: "Turn off", kind: "primary", run: () => apply(setEnabled(state, false), "Profile is off") },
	]);
	const reset = () => ask("Erase the whole profile?", "This removes every record, suggestion and dismissal. The profile stays on and starts empty. You cannot undo it.", [
		{ label: "Cancel" },
		{ label: "Erase profile", kind: "danger", run: () => apply(setEnabled(state, true, true), "Profile erased") },
	]);
	document.getElementById("app")!.replaceChildren(
		h("header", { class: "topbar" },
			h("div", { class: "brand" }, h("img", { src: "dev3-icon.png", alt: "dev3" }), h("div", {}, h("div", { class: "eyebrow" }, "PROTOTYPE · SYNTHETIC DATA"), h("h1", {}, "What agents know about you"))),
			state.enabled && h("div", { class: "row-actions" }, h("button", { type: "button", "data-focus": "reset", click: reset }, "Erase…"), h("button", { type: "button", "data-focus": "off", click: off }, "Turn off…"))),
		...(state.enabled ? profileCards() : [consentCard()]),
		h("section", { class: "stack", "aria-labelledby": "compare-title" },
			h("div", { style: "margin-top:14px" }, h("h2", { class: "section-title", id: "compare-title" }, "Before and after"), h("p", { class: "section-copy" }, QUEUE_ANSWER.question)),
			h("div", { class: "pair" },
				answerCard("Neutral answer", "What every task gets with the profile off", composeAnswer(QUEUE_ANSWER, formatDigest(null)), "before"),
				answerCard("Codex, using the profile", "Follows your changes above", composeAnswer(QUEUE_ANSWER, formatDigest(digest)), "after")),
			h("details", { class: "meta", "data-key": "digest" }, h("summary", {}, "What Codex received"), h("pre", { id: "digest" }, formatDigest(digest)))));
}

render();
