/**
 * `docs/ux/` is read in full by the `ux-principal` skill, so its size is a per-feature
 * token cost. Prose alone did not hold it: the July 2026 diet cut the tree to 131 KB and
 * wrote a ~35 KB cap on the decision log, and seven weeks later it was 307 KB with the
 * log at 92 KB and a per-feature plan file back on disk. The budget is asserted here.
 * See decisions/2026/08/21/split-ux-principal-from-the-better-skills.md.
 */

import { describe, expect, it } from "vitest";
import { readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const UX_DIR = fileURLToPath(new URL("../../../docs/ux", import.meta.url));

/**
 * A ratchet, not a target: each number is the file's size when the budget landed plus a few
 * KB, so a couple of ordinary PRs fit before anyone has to compact. `main` genuinely pushes
 * content into these files every week, and a budget with zero slack would fire on unrelated
 * work; a budget with unlimited slack is the prose cap that already failed.
 * Lowering one is always welcome. Raising one is a decision — compact the file, and if it
 * genuinely must grow, say why in the record above.
 *
 * The guard earned its keep twice before it even merged: #1450 added 6 KB to the bible, then
 * #1451/#1453/#1454/#1455 added another 8 KB across the tree, and each rebase failed loudly.
 *
 * `UX_DECISIONS.md` has been folded twice: some entries with a record are pointers, and 35 May and
 * June 2026 entries keep only the rule (`ux-log-reasons-2026-05-and-06`). The rest keep their
 * text; where a why exists nowhere else, write the record first, never delete it.
 */
/**
 * `PRODUCT_UX_BIBLE.md` went 122 → 123 for the §10 blast-radius row (a dialog that touches the
 * user's own repo states what it writes and what it pushes). Compaction ran first and only bought
 * ~200 bytes: §5.4a's walk-through evidence, which its record already held. The rest of the file's
 * fat is §10 rows whose why exists nowhere else — deleting those is the failure the note below
 * warns about, so the file grew by the size of one new rule instead. `TOTAL_BUDGET_KB` is
 * deliberately untouched: the tree cap is what actually bounds the per-feature token cost, and the
 * log entry for this rule is a one-line pointer so it still fits.
 *
 * 124 → 125 when §5.4b's tour rules were rewritten after the first live run: a pointing-only
 * overlay let the user click past its own step, so "a step points" split into two rules (it owns
 * the screen, and its button presses the real control) and the lost-anchor rule gained the
 * restart-or-leave state. Compaction ran three times inside §5.4b first and bought ~230 bytes —
 * two bullets merged, the intro shortened — leaving the section 57 bytes over. The rest of the
 * file is §10 rows whose why exists nowhere else.
 */
const BUDGET_KB: Record<string, number> = {
	// 139 → 140 for the §10 ⌘1–9 slot pins row (~190 B). The first cut of that row fitted by trimming
	// unrelated rationale (§5 rail, §10 space order) whose why exists nowhere else; review restored it.
	// The UX_DECISIONS entry is a one-line pointer to its record, so the tree total still fits.
	// 140 → 141 for the harness conversation surface (§5 + §12.3 rows): a new surface in a task's terminal slot.
	"PRODUCT_UX_BIBLE.md": 141,
	// 137 → 139 for plugin slots (§5.12): a new surface pattern every later surface migration lands
	// on — replace vs contribution slots, add-only extensions, what is never a slot, the Extensions
	// page grouping — plus the §5.1 registry bullet, the §5.10 move/swap menu and two §9 rows. `main`
	// had 16 bytes of headroom. Compaction ran first and bought ~420 B: §5.10's panel id list became
	// a pointer to the yaml's identical `panel_hideable`, §5.12's chooser defers to §5.11's, and the
	// §5.1 rationale lines were tightened. Why: decisions/2026/11/21/gui-plugin-slots-and-api-versioning.md.
	// 134 → 137 for board views (spec D25): §5.11 is a new surface family — the host, its
	// switcher/options chrome, four built-in views with narrow forms, and the not-a-destination
	// rule — plus its §5/§10/§12.3 rows. The stale `Proposed` board-filters row was compacted
	// into the observed one first; the section itself is one line per rule.
	// 133 → 134 for board-view extensions (spec D25): the §3 `Extension` object row — a new object
	// whose trust rule (danger consent, desktop-only install, remote may only switch all off) has
	// no other home in the file — plus Settings growing to eleven categories.
	// 132 → 133 for the keep-alive / auto-revive rule: a new durable task property
	// (`Task.keepAlive`, same class as draft/hibernated/sensitive) with a §3 object
	// note and a §10 placement row whose why — a cross-cutting property is never a
	// column — exists nowhere else in the file. Both additions were trimmed to the
	// bone first (the full reasoning lives in the decision record), leaving the file
	// a hair under the +1KB step. Matches the 122→123 single-new-rule precedent below.
	// 130 → 132 for §5.10's rewrite from a single boolean to per-control hiding
	// with Simplify View as a preset (real review feedback: the design moved
	// substantially between when the section shipped `Proposed` and the code
	// landing `Observed`). Marked `Observed` now that it is implemented — every
	// other implemented section in this file already is. `main` had ~120 bytes
	// of headroom; the rewrite is tighter per-clause than the section it
	// replaces but covers panel restore, header restore, and the never-hideable
	// list the old section never had to.
	//
	// 128 → 130 for §5.10 Simplify mode: a new global feature-visibility preference that
	// subsumes Advanced Experience and hides a closed surface list. Compaction ran first —
	// the section was cut from five paragraphs to three tight ones — but `main` had zero
	// headroom (127.98 of 128) before this landed, so even the compacted rule needed 2 of
	// the 2 KB raised. Status: Proposed, not yet implemented.
	//
	// 114 → 115 for `global_header.agent_rate_limit_indicator`: the header gained a second
	// mutation (the default-account switch, pinned-only) and an undocumented mutation on an
	// ambient readout is exactly what this manifest exists to prevent. Compaction was the
	// alternative and it meant deleting other rules' why — the failure the note above names.
	// Reasoning: decisions/2026/08/29/default-account-switch-lives-in-the-usage-flyout.md.
	//
	// 115 → 116 for one token: `git_status_badge` in `surfaces.sidebar.allowed`, because the
	// Active Tasks row now carries the task_card PR cluster. Twenty bytes, and the smallest
	// manifest change there is — but `main` had 7 bytes of headroom left, so the merge came to
	// 115.013 KB. Compaction ran first and found nothing free: no trailing whitespace, no
	// duplicate evidence paths, no blank-line runs, so the next 13 bytes would have come out of
	// another rule's why. `allowed` is the gate ux-principal reads to decide placement, so
	// leaving the token out would have made the shipped badge read as unsanctioned.
	// Reasoning: decisions/2026/08/30/sidebar-pr-badge-without-discovery-poll.md.
	//
	// 116 → 117 and the log 80 → 81 for `Task.hidden` (sidebar-only task visibility): two tokens in
	// `surfaces.sidebar.allowed`, a one-line `visibility` note, and one dated log entry. Compaction
	// ran first and is kept: both were drafted in full and folded to pointers at
	// decisions/2026/09/07/hide-tasks-from-active-sidebar.md, taking the yaml note from 341 bytes to
	// 168 and the log entry from 504 to 249. That was not enough, and the reason is the wall the
	// tree-cap note below predicted in as many words: `main` arrived at 3 bytes of headroom on the
	// yaml and 6 on the log, so the feature only fitted by documenting itself nowhere, which is the
	// one thing these manifests exist to prevent.
	//
	// Folding other entries was the sanctioned alternative and it was tried. 38 record-backed
	// entries in the log are still full prose, so the fat is real, but the largest (1213 bytes,
	// 2026-08-07 "A narrow control row sheds") cites one record covering only its §12.3 half: its
	// 340px measurement and the rejected ResizeObserver approach live nowhere else, and the log's
	// own header forbids compacting those. Deleting a why permanently to buy 200 bytes is worse than
	// this ratchet. The 38-entry fold is its own task and would pay for several features.
	//
	// NOT ratcheted for the agent-traffic inspector's one-message composer, and that is worth a
	// note because every entry above it was. The change reverses a prohibition written in all
	// three files — the bible's "no composer", the yaml's `send_message` under `forbidden`, the
	// surface table's "sending a message" — so it had to be documented in all three, and `main`
	// offered 11 bytes of headroom on the bible and 3 on the yaml. All three files came out at
	// or below where they started. Reasoning:
	// decisions/2026/09/12/agent-traffic-inspector-sends-one-short-message.md.
	//
	// What paid for it, in order of how much it bought: §5.9's bullets were rewrapped to one
	// line each (the "Coordination transport" bullet already was, so this made the section
	// consistent rather than inventing a style) and its prose tightened word by word with every
	// claim kept — "sit below the graph" → "Below the graph:", the route named once instead of
	// twice, "even when read" → "read or not". The fs-observer sentence folded, because
	// decisions/2026/09/05/ carries it in full and at greater length. In the yaml the `note`
	// stopped indexing §5.9's contents by name and `evidence` names the agent-traffic DIRECTORY
	// instead of two files inside it. In the log the record-backed 2026-08-14
	// agent-message-toast entry folded to a pointer — this file's own doctrine, and its record
	// carries every element of it.
	//
	// The rule itself also shrank, from 530 bytes to 173, and sits INSIDE the "Inspect before
	// navigating" bullet rather than being a tenth one.
	//
	// One rule came BACK after a review pass and is the reason §5.9 has no slack left: the
	// fs-observer sentence had been folded into decisions/2026/09/05/ on the grounds that the
	// record carries it, and "no renderer poll" plus "close at exit" are rules rather than
	// colour, so it is stated in the bible again (100 bytes). It is funded by two further rounds
	// of wording cuts across §5.9 and the §4 row — every claim kept, checked phrase by phrase,
	// down to dropping a derivable `shared/` path prefix from the Evidence line. The §4 row's
	// wording is Seq 1907's, taken verbatim from its cross-task staging artifact so the three
	// traffic branches do not each invent one.
	//
	// Nothing was traded away to pay for it. Three clauses are the ones to protect if this
	// section is squeezed again: the §4 surface table's sanction for the composer, the "sole
	// write" clause that stops the next agent adding a second write to this screen, and the
	// stopped-session warning. §5.9 is at its floor — every sentence in it is one distinct rule
	// stated once, and the bible has EIGHT bytes of slack. The next traffic feature needs its
	// own compaction pass before it writes a word here.
	// 126 → 127 for the `harness_conversation` surface (its states and narrow rules).
	// 127 → 128 for its H3 content (tool and thinking cards, click-to-load images, interrupted/version states).
	// 128 → 129 for its `side_panels` (the task dock as a dev3 conversation's side panels): main had 27 B left.
	"ux-architecture.yaml": 129,
	// 125 → 126 for `surfaces.plugin_slots` (allowed/forbidden for every slot) and the bar model's
	// `registry` line. `main` had zero bytes of headroom; the entry was cut to the bare tokens first.
	// 122 → 125 for board views (spec D25): `board_view_host` and `board_view_table/_tree/_attention`
	// surfaces, their narrow rows, and the `board-view-is-not-a-destination` placement rule.
	// 121 → 122 for board-view extensions (spec D25): the new `objects.extension` entry.
	// 120 → 121 for `surfaces.context_menu.task_menu` plus `row_context_menu` in
	// `surfaces.sidebar.allowed`: the row context menu the §10 budget row has named as the
	// sidebar's overflow home since it was written finally exists, and one shared task menu
	// now serves the card and the row. `main` had ~75 bytes of headroom, and the rule is what
	// stops the next agent forking a second per-surface menu, so it cannot be a pointer alone.
	// Reasoning: decisions/2026/09/22/one-task-context-menu-for-card-and-sidebar-row.md.
	// 119 → 120: `surfaces.settings.simplify_mode` rewritten for per-control
	// hiding (panel restore, header restore, preset-only list, never-hideable
	// list) — the same review-driven rework as the bible's §5.10, status
	// proposed -> observed. `main` had ~450 bytes of headroom.
	// 117 → 119 and the log 81 → 82 for `surfaces.settings.simplify_mode`: the closed
	// hide-list + never-hides list for the new Simplify preference. Compacted first
	// (dropped one duplicated evidence line, shortened every string value) but `main`
	// had ~50 bytes of headroom on each file before this landed. Status: Proposed.
	// 84 → 85: the board-views pointer (bible §5.11), already the one-line form.
	"UX_DECISIONS.md": 85,
	// 82 → 83: two follow-up log entries the same day widened `simplify_mode`'s hide-list
	// and swapped spawn-extra-agent back for the Setup Dev Server prompt. Each entry is
	// already the compact one-line-rule form; `main` had ~90 bytes of headroom for both.
	// 83 → 84: the keep-alive / auto-revive decision pointer (bible §3/§10, its why in
	// decisions/2026/10/20/). Already the compact one-line form; the index had no headroom.
};

/**
 * The whole tree, so a new file cannot slip past a per-file budget.
 *
 * Re-ratcheted 306 → 309 when first-run doctrine landed (bible §5.4a), and the reason is the
 * zero-slack failure the comment above predicts: `main` had reached 305.1 KB of 306, so the tree
 * cap was firing on any addition at all while every per-file cap still had room. Compaction ran
 * first and hit the floor — `UX_DECISIONS.md` now folds 26 record-backed entries instead of 24
 * (the 2026-08-21 prompt-preset entry was still carrying prose its record already held), and
 * §5.4a is five rules with its why in `decisions/2026/08/22/first-run-advertises-help-mode.md`.
 * The three per-file numbers are deliberately untouched.
 *
 * 309 → 310 for the §5.4a rule that a first-run-only action lives in the first-run strip rather
 * than beside the screen's primary action. Compaction was attempted first and found nothing: every
 * record-backed entry in `UX_DECISIONS.md` is already a one-line pointer (the longest remaining
 * entries carry a why that exists nowhere else, which the note above forbids deleting), so the
 * tree was genuinely at 309.3 of 309 with no fat left. The new log entry is itself a pointer.
 */
/**
 * 310 → 313, the bible 123 → 124 and the yaml 110 → 111, for §5.4b + the `guided_tour` surface.
 *
 * Compaction ran first and this time it found something real, which is why the ratchet is 3 KB and
 * not 4: §5.4a's "multi-step tours are no longer banned as a class", the yaml's `reject` comment
 * saying the same, and the 2026-08-22 log entry's copy of it are all superseded by §5.4b existing,
 * so all three folded. Beyond that it is the floor the note above describes — every record-backed
 * entry in `UX_DECISIONS.md` is already a pointer, and the remaining full entries carry whys that
 * exist nowhere else. What earned the rest is that a tour is a new SURFACE TYPE rather than another
 * rule about an existing one: with no manifest entry, the next agent adding a walk-through invents a
 * second mechanism — precisely the drift this tree exists to stop. The new log entry is a pointer.
 */
/**
 * 313 → 319, the bible 125 → 128 and the yaml 111 → 113, for §5.9 + the `agent_traffic_log` surface
 * and the `agent_traffic_readout` header slot.
 *
 * The bible's third KB is the one this note has to justify, because §5.9 was written twice: the
 * first ruling (a glyph present while a pair spoke in the last hour) was rejected on sight of it
 * running, and the replacement — kebab home, bar slot earned by unread, never on a phone bar — is
 * strictly more rule per surface. Compaction ran on §5.9 itself three times before this bump and
 * bought ~1.4 KB (the retention/evidence lines folded, the phone rationale stated once instead of
 * twice, the unread mechanics merged into the home bullet); the remaining 110 bytes could only come
 * out of the rulings themselves, which the note above forbids deleting.
 *
 * Compaction was attempted first and found nothing new: the entries this tree still carries in full
 * are the ones whose why exists nowhere else, and every record-backed entry is already a pointer.
 * What earns the ratchet is the same thing §5.4b earned it for — a new SURFACE, not another rule
 * about an existing one. Two rulings here are the kind an agent re-litigates from scratch without a
 * manifest entry: that a header readout may be CONDITIONAL rather than spending the one permanent
 * ambient slot, and that a log with a 30-day history is still an overlay rather than a ninth
 * destination. The new log entry is itself a pointer to `decisions/2026/08/25/`.
 */
/**
 * 319 → 320 and the yaml 113 → 114, for the rule that the agent-traffic feature is gated behind an
 * experimental setting and that OFF means invisible rather than greyed out.
 *
 * Compaction ran first and bought ~200 bytes inside the two agent-traffic entries: the readout's
 * localStorage key and the phone sheet's "28 GB / 5.8 ms" example are implementation detail the
 * bible and the code already carry, and the log's `note` was restating its own forbidden-filter
 * rule twice. That covered half the addition; the rest is the rule itself.
 *
 * What earns the KB is that "hidden, not disabled" contradicts the mechanism the native menu
 * already has — `meetsContext` greys items out, which is right for "no task selected" and wrong for
 * a feature the user switched off. Without the entry the next agent adding a flagged surface
 * reaches for the disable path and ships a permanently dead row. The why in full lives in
 * `decisions/2026/08/26/gate-agent-traffic-behind-an-experimental-setting.md`.
 */
/**
 * The terminal-font picker's placement rule spends the headroom left above rather than
 * ratcheting again: its log entry was drafted full, then folded to a two-line pointer once
 * its record existed, ~0.2 KB.
 */
/**
 * 320 → 340, on Arseny's own ruling, for the rule that a conditional header slot keys off data and
 * not off having been read (bible §5.9 / yaml `agent_traffic_readout`) — and to stop this number
 * being re-litigated every week.
 *
 * The change itself is small and was compacted first: the new rule and the two entries it supersedes
 * were rewritten three times, taking its footprint from ~690 bytes to ~420, with the reverted-rule
 * history left only in `decisions/2026/08/26/header-slot-presence-follows-data-not-unread.md`. That
 * compaction stays; the headroom is not a licence to put the narration back.
 *
 * What earns twenty KB rather than one is that the previous number had stopped being a budget. `main`
 * alone had reached 319.58 of 320, so ANY addition failed the aggregate job — this branch was red
 * twice from unrelated PRs landing docs growth while it was open — and the four ratchets before this
 * one each bought a single KB and were spent within days. Ten bytes of slack is a counter, not a
 * budget.
 *
 * Note for whoever hits the next wall: it will not be this number. The three PER-FILE caps sum to
 * 322 KB and have ~2 KB of combined room left (bible 127.6/128, yaml 113.8/114, log 78.6/80), so
 * they are the binding constraint from here, and the tree cap is what it was designed to be — a
 * backstop against a fourth file appearing. Per-file caps are deliberately untouched: they are what
 * keeps one document from bloating, and lowering one is still always welcome.
 */
// 340 → 347: the board-views raises above (3 + 3 + 1 KB), nothing else.
// 347 → 350: the plugin-slots raises above (2 + 1 KB); the tree had ~1 KB but the new rules need ~4.
// 350 → 352: the harness-conversation raises above (1 + 1 KB).
// 352 → 353: the harness H3 yaml raise above.
const TOTAL_BUDGET_KB = 353;

/**
 * A byte allowance on top of one KB budget, and the only one there is.
 *
 * `PRODUCT_UX_BIBLE.md` +64 B: three independently requested agent-traffic
 * capabilities (a short-message composer, a conversation reader and a text
 * terminal snapshot) land in one §5.9 and one §4 row, and three rulings had to be
 * preserved alongside them — the live-traffic append rule restored to the ACTIVE
 * manifest rather than an ADR, the §4 row listing all three capabilities with the
 * forbidden launch/terminal scope, and an explicit cross-reference wherever a rule
 * is stated once in the yaml. Those cost ~241 B against the 16 B that five
 * compaction passes by three agents had left, and §5.9 yields no more without
 * narrowing a rule.
 *
 * It is expressed in BYTES, not by moving the KB numbers, so the baseline stays
 * the baseline and the exception stays visible and small. `BUDGET_KB` and
 * `TOTAL_BUDGET_KB` are deliberately untouched; lowering this to 0 is always
 * welcome once the tree has room again.
 */
const EXTRA_BYTES: Record<string, number> = {
	"PRODUCT_UX_BIBLE.md": 64,
};

const entries = readdirSync(UX_DIR, { withFileTypes: true });
const kb = (name: string) => statSync(`${UX_DIR}/${name}`).size / 1024;
const bytes = (name: string) => statSync(`${UX_DIR}/${name}`).size;
const budgetBytes = (name: string, budget: number) => budget * 1024 + (EXTRA_BYTES[name] ?? 0);

describe("docs/ux budget", () => {
	it("holds exactly the three canonical manifest files", () => {
		const unexpected = entries
			.map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
			.filter((name) => !(name in BUDGET_KB));
		expect(
			unexpected,
			"Cause: per-feature plans, audit reports and manifest changelogs were deleted once already — they are never re-read and they churn every diff.\n" +
				"Fix: the UX plan is chat/PR output. A durable rule belongs in PRODUCT_UX_BIBLE.md or ux-architecture.yaml; its why belongs in UX_DECISIONS.md.\n" +
				`Unexpected: ${unexpected.join(", ")}`,
		).toEqual([]);
	});

	it.each(Object.entries(BUDGET_KB))("keeps %s under its budget", (name, budget) => {
		const actual = bytes(name);
		const allowed = budgetBytes(name, budget);
		expect(
			actual <= allowed,
			`${name} is ${actual} B, over its ${allowed} B budget (${budget} KB${EXTRA_BYTES[name] ? ` + ${EXTRA_BYTES[name]} B` : ""}).\n` +
				"Cause: every planning run reads this file, so growth is a recurring token cost.\n" +
				"Fix: compact it — absorb settled decisions into the bible and shrink their log entries to a dated pointer. Do not raise the number to match reality.",
		).toBe(true);
	});

	it("keeps the whole tree under its budget", () => {
		const total = entries.filter((entry) => entry.isFile()).reduce((sum, entry) => sum + kb(entry.name), 0);
		expect(
			total <= TOTAL_BUDGET_KB,
			`docs/ux is ${total.toFixed(1)} KB, over its ${TOTAL_BUDGET_KB} KB budget. Compact before adding.`,
		).toBe(true);
	});
});
