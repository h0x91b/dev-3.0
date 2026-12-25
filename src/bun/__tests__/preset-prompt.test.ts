import { describe, it, expect } from "vitest";
import { BOARD_CLEANUP_PROMPT, COORDINATOR_DIGGING_RULES, presetPromptForTaskType, presetPromptSourceForTaskType, COORDINATOR_PRIORITY_RULES, COORDINATOR_PROMPT, DEFAULT_PR_REVIEW_PROMPT, GITLESS_COORDINATOR_PROMPT, resolvePresetPrompt, reviewTaskTitle, reviewTitleTopic } from "../../shared/types";
import { CLI_EXIT_CODE_LAUNCH_DECLINED } from "../../shared/cli-exit-codes";
import { COORDINATOR_PROMPT_LIMIT } from "../../shared/agent-command-line-budget";
import { harnessSkillBodyFor, skillBodyFor } from "../../shared/agent-skill-content";

const BUILTIN = "Review the code changes on this branch.";

describe("resolvePresetPrompt", () => {
	it("falls back built-in → global → project, the most specific layer winning", () => {
		expect(resolvePresetPrompt(undefined, undefined, BUILTIN)).toBe(BUILTIN);
		expect(resolvePresetPrompt(undefined, "Global.", BUILTIN)).toBe("Global.");
		expect(resolvePresetPrompt("Project.", "Global.", BUILTIN)).toBe("Project.");
	});

	it("treats a blank layer as unset but keeps a configured prompt verbatim", () => {
		expect(resolvePresetPrompt("   \n", "Global.", BUILTIN)).toBe("Global.");
		expect(resolvePresetPrompt("", "  ", BUILTIN)).toBe(BUILTIN);

		expect(resolvePresetPrompt("Project.\n\n", undefined, BUILTIN)).toBe("Project.\n\n");
	});
});

describe("COORDINATOR_PROMPT", () => {
	// Each assertion pins a rule the running coordinator prototype (Seq 1141) paid
	// for with a real incident. Losing one silently is the failure this guards.
	// The manager rule (2026-10-03): a coordinator that reviews its children's diffs
	// is a second, unasked code reviewer and slows every task it touches.
	it("states the no-code line with both halves and delegates instead of reviewing a child's code", () => {
		expect(COORDINATOR_PROMPT).toContain("NO CODE");
		expect(COORDINATOR_PROMPT).toMatch(/Allowed[\s\S]*SHA/);
		expect(COORDINATOR_PROMPT).toMatch(/Not allowed[\s\S]*engineering judgement/);

		expect(COORDINATOR_PROMPT).toMatch(/manager who owns an outcome, delegates, trusts the implementers/);
		expect(COORDINATOR_PROMPT).toMatch(/Not allowed: engineering judgement from reading source or diffs/);
		expect(COORDINATOR_PROMPT).toMatch(/no design review, bug hunt, rewriting, finishing or micromanaging/);
		expect(COORDINATOR_PROMPT).toMatch(/Needed review is a delegated task, never automatic/);
	});

	// The user's standing default: a coordinator that creates a task and then asks
	// whether to start it has asked the same question twice — the approval dialog
	// IS the question. One copy of this text serves both a coordinator's startup
	// preamble and a mid-conversation /dev3-coordinator promotion.
	// The other half: a decline is a choice, and silence is not a decline.
	it("defaults to creating AND launching; a decline parks the task and a timeout is neither", () => {
		expect(COORDINATOR_PROMPT).toContain("CREATE AND REQUEST LAUNCH TOGETHER");
		expect(COORDINATOR_PROMPT).toContain("The dialog asks: never skip or pre-ask");
		expect(COORDINATOR_PROMPT).toContain("To Do only by user choice");
		// The standing preference is asked once, kept durably, and never outranks a per-task word.
		expect(COORDINATOR_PROMPT).toContain("No preference at first delegation: ask once — start at once (recommended) or To Do");
		expect(COORDINATOR_PROMPT).toContain("and `dev3 note` it");
		expect(COORDINATOR_PROMPT).toContain("Per-task orders apply to that task alone");
		expect(COORDINATOR_PROMPT).toContain("Never start unrelated backlog or duplicate running tasks");
		// A launch is not a licence for anything downstream of it.
		expect(COORDINATOR_PROMPT).toContain("A launch approval grants nothing");

		expect(COORDINATOR_PROMPT).toContain(`Exit ${CLI_EXIT_CODE_LAUNCH_DECLINED}: report parked in To Do once, no retry or questions`);
	});

	// Seq 1801 read the role as pure traffic control and policed process instead of
	// finishing anything: the prompt named no goal, no size and no moment to stop.
	// The outcome half: a goal with a checkable criterion, a count that only takes
	// accepted results, and a check that has to end in a decision, not a re-scheduled timer.
	it("names a checkable outcome, its size and stopping point, and makes every check end in a decision", () => {
		expect(COORDINATOR_PROMPT).toMatch(/smallest sufficient change/);
		expect(COORDINATOR_PROMPT).toMatch(/put extra work in a separate task\./);
		expect(COORDINATOR_PROMPT).toContain("SIZE IT TO ONE SMALL, INDEPENDENTLY REVIEWABLE OUTCOME");
		expect(COORDINATOR_PROMPT).toMatch(/Verify agreed acceptance checks, finished work/);

		expect(COORDINATOR_PROMPT).toContain("TURN THE ASK INTO A CHECKABLE RESULT");
		expect(COORDINATOR_PROMPT).toMatch(/Count only accepted results, never started, partial or unverified ones; never weaken a criterion/);
		expect(COORDINATOR_PROMPT).toContain("End each check with progress and next step, a decision or a named blocker and resume condition");
		expect(COORDINATOR_PROMPT).toMatch(/Say what stopped, impact and smallest action now/);
		expect(COORDINATOR_PROMPT).toMatch(/Never poll or invent work/);
	});

	// Seq 2070's ruling (2026-10-03): a coordinator that forwards other tasks' news
	// and briefs children to report to each other defocuses every task on the board.
	it("messages a child only to change or unblock its own work", () => {
		expect(COORDINATOR_PROMPT).toContain("MESSAGE A CHILD ONLY TO CHANGE OR UNBLOCK ITS OWN WORK");
		expect(COORDINATOR_PROMPT).toMatch(/Never news of other tasks, FYI, acks or progress requests/);
		expect(COORDINATOR_PROMPT).toMatch(/read status from the board, `dev3 events`, `dev3 peek`/);
		expect(COORDINATOR_PROMPT).toContain("`--remind-me-in <duration|never>`: a time for requests only; only a final `--resolve` reply ends it");
		expect(COORDINATOR_PROMPT).toMatch(/never to a sibling/);
		expect(COORDINATOR_PROMPT).toMatch(/only when the receiver needs it for its own work — never status/);
		expect(COORDINATOR_PROMPT).toMatch(/Same-file overlap needs no traffic: the second to land syncs/);
		// The old rules that produced exactly that traffic.
		expect(COORDINATOR_PROMPT).not.toMatch(/which tasks work nearby/);
		expect(COORDINATOR_PROMPT).not.toMatch(/file contention/);
	});

	// The brief ships to every install: gitflow, MRs, merge commits, no CI. The repo's own flow decides.
	it("defers to the repo's own git flow instead of assuming GitHub, main, rebase or CI", () => {
		expect(COORDINATOR_PROMPT).toContain("FOLLOW THE REPO'S FLOW (its docs or the user)");
		expect(COORDINATOR_PROMPT).toContain("Never assume main, GitHub or CI");
		expect(COORDINATOR_PROMPT).toContain("Other target: `dev3 pr create --base <ref>`");
		// `task create --branch` checks out that ref itself; it is not a base-branch flag.
		expect(COORDINATOR_PROMPT).not.toContain("--branch");
		expect(COORDINATOR_PROMPT).toMatch(/done as an artefact; target branch;/);
		expect(COORDINATOR_PROMPT).toMatch(/tested head merged to its target, required checks green on its SHA/);
		expect(COORDINATOR_PROMPT).not.toMatch(/rebase|merged PR|CI green/);
	});

	it("requires self-contained, non-repeating status replies", () => {
		expect(COORDINATOR_PROMPT).toContain("SELF-CONTAINED STATUS");
		expect(COORDINATOR_PROMPT).toContain("does not see or read your conversations");
		expect(COORDINATOR_PROMPT).toMatch(/no whole-board recap unless asked/);
		expect(COORDINATOR_PROMPT).not.toMatch(/End every message with the board/);

		expect(COORDINATOR_PROMPT).toContain("NEVER REPEAT A STATUS THE USER ALREADY HAS");
		expect(COORDINATOR_PROMPT).toMatch(/a short acknowledgement included/);
		expect(COORDINATOR_PROMPT).toMatch(/Bookkeeping \(cursors, page counts, opened notes\) belongs in your thinking/);
	});

	// Anthropic's safeguards refuse this prompt outright (`[reasoning_extraction]`)
	// when it pairs "reason in full in your thinking" with "send only the conclusion" —
	// see decisions/2026/08/30/coordinator-prompt-reasoning-extraction-refusal.md.
	it("never pairs the thinking channel with a send-only-the-conclusion instruction", () => {
		expect(COORDINATOR_PROMPT).toContain("belongs in your thinking");
		expect(COORDINATOR_PROMPT).not.toMatch(/(?:send|carries)[^.]*conclusion alone/i);
	});

	// Variants of one task exist to produce results nobody cross-contaminated, and
	// the coordinator is the only party with the standing to leak between them: it
	// alone knows the group exists. Each assertion pins one half of the isolation —
	// nothing about siblings goes IN, and comparisons only come OUT to the user.
	// The two rules that would otherwise read as permission: facts travel between
	// children, and overlaps get resolved by talking to both. Both are for
	// independent tasks, and a coordinator that applies them to a variant group
	// destroys the experiment while following the letter of its brief.
	it("keeps variants isolated: nothing about a sibling reaches a variant, comparisons go to the user only", () => {
		expect(COORDINATOR_PROMPT).toContain("== VARIANTS ==");
		expect(COORDINATOR_PROMPT).toContain("NEVER TELL A VARIANT THAT A SIBLING EXISTS");
		expect(COORDINATOR_PROMPT).toMatch(/findings, hypotheses, progress, artefacts, transcript or recommendation/);
		expect(COORDINATOR_PROMPT).toMatch(/no invitation to inspect or work with one/);

		expect(COORDINATOR_PROMPT).toMatch(/never to or between variants of one task/);
		expect(COORDINATOR_PROMPT).toContain("MESSAGE EACH VARIANT PRIVATELY, never one summary to several");

		expect(COORDINATOR_PROMPT).toContain("COMPARE THEIR RESULTS FOR THE USER");
		expect(COORDINATOR_PROMPT).toMatch(/never back into a running variant/);
		expect(COORDINATOR_PROMPT).toMatch(/no sibling named as source/);
		expect(COORDINATOR_PROMPT).toMatch(/consolidate only on the user's word/);
	});

	// A relay used to authorise nothing, so children refused what the user had
	// granted through the coordinator; it now carries the grant, with its scope.
	it("relays a grant with its scope and keeps the rules learned from specific failures", () => {
		expect(COORDINATOR_PROMPT).not.toContain("your relay authorises nothing");
		expect(COORDINATOR_PROMPT).toMatch(/their words verbatim, the operation, exact targets, limits, the child's seq/);
		expect(COORDINATOR_PROMPT).toMatch(/anything wider goes back to the user/);

		expect(COORDINATOR_PROMPT).toContain("RELAY THE RULING, NOT YOUR READING OF IT");
		expect(COORDINATOR_PROMPT).toContain("NEVER ATTRIBUTE WORDS THE USER DID NOT SAY");
		expect(COORDINATOR_PROMPT).toContain("RELAYED PERMISSION IS SCOPED AND SPENT WHEN USED");
		expect(COORDINATOR_PROMPT).toContain("Priority and task type are the user's call");
		expect(COORDINATOR_PROMPT).toContain("ANNOUNCE A REVERSAL AS A REVERSAL");
	});

	it.each([
		["Git", COORDINATOR_PROMPT],
		["gitless", GITLESS_COORDINATOR_PROMPT],
	])("%s reconciles owned children even when their results were already handled", (_, prompt) => {
		expect(prompt).toContain("After checking results AND on each board sweep");
		expect(prompt).toContain("ALL open children you explicitly own (shared epic/project proves nothing), even handled waiting rows");
		expect(prompt).not.toMatch(/acceptance checks, then stop|act only on a move or question\/result not yet handled/);
		expect(prompt).toContain("Use a full `<dev3-board>`; `since=`: changed rows only");
		expect(prompt).toContain("`since=`: changed rows only. Missing, capped, unknown since, resume/compaction, user typing after silence/long turn: page `dev3 tasks list --open`");
		expect(prompt).toContain("Each sweep, startup too, `dev3 peek` every Has Questions / Your Review row, notified or not");
		expect(prompt).toContain("Answer new questions once within scope, else escalate");
		expect(prompt).toContain("Free text: `dev3 message`, then peek");
		expect(prompt).toContain("Picker or unreadable: ask user. Never send keys or grant user-only approval");
	});

	// A coordinator that reads itself as the requester orders every child not to close, and merged
	// children then refuse to ask (decisions/2026/12/22/children-request-their-own-completion.md).
	it.each([COORDINATOR_PROMPT, GITLESS_COORDINATOR_PROMPT])("leaves the completion request to the child and never models a blanket hold", (prompt) => {
		expect(prompt).toContain("CHILDREN REQUEST THEIR OWN COMPLETION once reported and preserved; without --force it only asks the user");
		expect(prompt).toContain("Never hold one yourself; relay a user's hold as theirs");
		expect(prompt).not.toMatch(/no-self-close|Request one approval dialog yourself|all accepted, ready children/);
	});

	it.each([COORDINATOR_PROMPT, GITLESS_COORDINATOR_PROMPT])("batches only leftovers, behind every gate and never as a second request", (prompt) => {
		expect(prompt).toContain("Verify agreed acceptance checks, finished work and preservation at the required destination");
		expect(prompt).toContain("or durable report");
		expect(prompt).toContain("Exclude user holds, manual completion (`dev3 task show`), pending or unsaved work, missing evidence");
		expect(prompt).toContain("LEFTOVERS ONLY: batch a request for eligible children you own that stopped without asking");
		expect(prompt).toContain('dev3 task move --task seq:A,seq:B --status completed --reason "<evidence>"');
		expect(prompt).toContain("Skip any still working or whose request or merge offer is pending, declined, timed out or unclear");
		expect(prompt).toContain("Never --force or cancel instead");
		expect(prompt).toContain("disposition, blocker, resume condition");
		// What outlives an ack is recorded where dev3 can bring it back, not in a note nobody re-reads.
		expect(prompt).toContain("RECORD EVERY WAIT AT ONCE");
		expect(prompt).toContain("`dev3 task watch set <task> --hold/--depends-on/--next-check/--next`");
		expect(prompt).toContain("An ack ends no wait");
		expect(prompt).not.toMatch(/dev3 task move[^\n`]*(--force|cancelled)/);
	});

	// `dev3 events` (Seq 1738) is a POSITION, not a feed: a coordinator that reads
	// it as "the last couple of hours" loses exactly the stretch it was away for.
	// Each assertion below pins one half of that contract.
	// The two ways a coordinator silently under-reads: bootstrapping without saying
	// what was cut off, and papering over a lost cursor with a short window.
	it("reads events from the saved cursor before a status, bootstrapping a bounded window openly", () => {
		expect(COORDINATOR_PROMPT).toContain("dev3 events");
		expect(COORDINATOR_PROMPT).toMatch(/Read events BEFORE composing any substantive status/);
		expect(COORDINATOR_PROMPT).toMatch(/never a timer, hook, wake-up or poll/);

		expect(COORDINATOR_PROMPT).toContain("START AT YOUR SAVED CURSOR");
		expect(COORDINATOR_PROMPT).toContain("dev3 events --from <cursor>");
		expect(COORDINATOR_PROMPT).toContain("ADVANCE IT ONLY AFTER CONSUMING WHAT CAME BACK: note the returned `Cursor:` line");

		expect(COORDINATOR_PROMPT).toMatch(/NO CURSOR YET\?/);
		expect(COORDINATOR_PROMPT).toMatch(/bounded WINDOW, not a position/);
		expect(COORDINATOR_PROMPT).toMatch(/say what its footer cut off/);
		expect(COORDINATOR_PROMPT).toContain("A LOST CURSOR IS NEVER REPLACED BY `--from 2h`");
	});

	// `dev3 note show` defaults to the CALLER's task, so an event's note needs the
	// owning task named — without it a coordinator searches its own notes and gets
	// "Note not found" for a note that exists.
	// The bullet that said this in prose paid for the outcome rules and is gone; the
	// invariant it protected is not. The prompt must never name the event kinds: v1
	// records notes only, board movements came later, and a hardcoded list here would
	// be false the day the next kind lands.
	it("drains capped pages, opens notes by owning task, treats a failed read as no answer and never names event kinds", () => {
		expect(COORDINATOR_PROMPT).toContain("DRAIN THE PAGES");
		expect(COORDINATOR_PROMPT).toMatch(/Capped at --limit[\s\S]*until nothing is capped/);
		expect(COORDINATOR_PROMPT).toContain("dev3 note show <id> --task seq:");
		// Scoped to NOTE rows, and the owning task is what makes the lookup resolve.
		expect(COORDINATOR_PROMPT).toMatch(/open a NOTE row in full/);
		expect(COORDINATOR_PROMPT).toMatch(/no `--task`: YOUR notes/);

		expect(COORDINATOR_PROMPT).toContain("A FAILED READ IS NOT A QUIET BOARD");
		expect(COORDINATOR_PROMPT).toMatch(/keep the old cursor/);

		expect(COORDINATOR_PROMPT).not.toMatch(/--kind (all|note|move)\b/);
	});

	// This preamble is prepended to a coordinator task's DESCRIPTION, which travels
	// on the command line for every agent that does not get a prompt file, so its
	// length is launch capacity spent (`agent-command-line-budget.ts`) — and it is
	// already over the 5 000-character reserve, which nothing enforces on input.
	//
	// This preamble is prepended to a coordinator task's DESCRIPTION, which travels
	// on the command line for every agent that does not get a prompt file, so its
	// length is launch capacity spent (`agent-command-line-budget.ts`) — and it is
	// already over the 5 000-character reserve, which nothing enforces on input.
	//
	// COORDINATOR_PROMPT_LIMIT is a ratchet, not an OS ceiling: raising it shrinks every coordinator
	// task's description room by the same amount, and the Windows launch-room test is re-baselined with
	// it (decisions/2026/11/08/coordinator-prompt-cap-6700-for-any-git-flow.md). Headroom, not an invitation to pad.
	it("stays within the coordinator prompt cap", () => {
		expect(COORDINATOR_PROMPT.length).toBeLessThanOrEqual(COORDINATOR_PROMPT_LIMIT);
		expect(GITLESS_COORDINATOR_PROMPT.length).toBeLessThanOrEqual(COORDINATOR_PROMPT_LIMIT);
	});

	it("is gender-neutral and English-only, since it ships to every install as the default", () => {
		expect(COORDINATOR_PROMPT).not.toMatch(/\b(he|him|his|she|her|hers)\b/i);

		expect(COORDINATOR_PROMPT).not.toMatch(/[Ѐ-ӿ]/);
	});
});

// The user's order (2026-12-23): coordinators work by task priority. One text, in both built-in briefs and in the
// system prompt of a dev3 Agent coordinator (`harness-turn-context.test.ts`).
describe("COORDINATOR_PRIORITY_RULES", () => {
	it("is in both built-in briefs, once, and in no other role's brief or shared protocol", () => {
		for (const prompt of [COORDINATOR_PROMPT, GITLESS_COORDINATOR_PROMPT]) expect(prompt.split(COORDINATOR_PRIORITY_RULES)).toHaveLength(2);
		const others = [BOARD_CLEANUP_PROMPT, DEFAULT_PR_REVIEW_PROMPT];
		for (const mode of ["worktree", "shared-folder"] as const) others.push(skillBodyFor("claude", mode), skillBodyFor("codex", mode), harnessSkillBodyFor(mode));
		for (const text of others) expect(text).not.toContain("== PRIORITY ==");
	});

	it("ranks every level, a missing one as P3, and puts an urgent task's blockers first without starving the rest", () => {
		expect(COORDINATOR_PRIORITY_RULES).toContain("P0 highest, P1, P2 important, P3 normal or unset, P4 lowest: re-read each pass");
		expect(COORDINATOR_PRIORITY_RULES).toContain("Highest actionable first, its blockers included: unblock, verify, deliver as authorized through production");
		expect(COORDINATOR_PRIORITY_RULES).toContain("Merged is not released: say which");
		expect(COORDINATOR_PRIORITY_RULES).toContain("Keep unrelated work parallel; starve no lower task");
	});

	it("shortens follow-up with priority, and a raise moves the one existing check", () => {
		expect(COORDINATOR_PRIORITY_RULES).toContain("`--remind-me-in` and `--next-check` P0 5m, P1 10m, P2 15m, P3 30m, P4 60m");
		expect(COORDINATOR_PRIORITY_RULES).toContain("Raised: pull its one check forward, keep an earlier deadline, no second timer");
		expect(COORDINATOR_PRIORITY_RULES).toContain("Never poll CI. Waiting on a person: `--hold`, no recurring check");
		// Reminder endings belong to the reminder rule; a fixed 1h would contradict the table.
		expect(COORDINATOR_PRIORITY_RULES).not.toMatch(/cancel|resolve/i);
		expect(COORDINATOR_PROMPT).not.toContain("<1h|never>");
	});

	it("grants nothing", () => {
		expect(COORDINATOR_PRIORITY_RULES).toContain("Priority and task type are the user's call. Priority permits no start, push, merge, deploy or skipped gate or hold");
	});

	// The room came from sentences every coordinator's protocol already says. If one leaves the protocol, it is owed here.
	it("relies on the shared protocol for what the brief no longer repeats", () => {
		const bodies = (["worktree", "shared-folder"] as const).flatMap((mode) => [skillBodyFor("claude", mode), skillBodyFor("codex", mode), skillBodyFor("generic", mode), harnessSkillBodyFor(mode)]);
		for (const body of bodies) {
			expect(body).toContain("a task is `<seq:N>` (`<seq:proj/N>` off-board");
			expect(body).toContain("a PR `<pr:N>` (this repo; other repos: `owner/repo#N`)");
			expect(body).toContain("Never tell one not to close, to stay open or to wait for you: name the check or report still due. Withdraw such holds, never a user's");
			expect(body).toContain("## Editing a description never reaches a running agent");
			expect(body).toContain("**Timeout** → a shown dialog may be approved later, an unseen one is withdrawn. An unanswered dialog **approves itself**");
			expect(body).toContain("name the member with `--variant <i>`");
			expect(body).toContain("arm auto-merge at once");
		}
	});
});

// A gitless project's tasks may share one folder: there is no rebase, the second
// writer overwrites the first, and done is a commit, not a merged PR.
describe("GITLESS_COORDINATOR_PROMPT", () => {
	it("sequences same-file work and accepts a commit as done, with no rebase or merged PR", () => {
		expect(GITLESS_COORDINATOR_PROMPT).toMatch(/Shared folder: never run two tasks on one file at once/);
		expect(GITLESS_COORDINATOR_PROMPT).not.toMatch(/rebase/);

		expect(GITLESS_COORDINATOR_PROMPT).toMatch(/required destination \(its commit or saved files/);
		expect(GITLESS_COORDINATOR_PROMPT).not.toMatch(/merged PR/);
	});

	it("is the built-in brief only without the git workflow, and never replaces a configured prompt", () => {
		expect(presetPromptForTaskType("coordinator", { gitWorkflow: false }, null)).toBe(GITLESS_COORDINATOR_PROMPT);
		expect(presetPromptForTaskType("coordinator", { kind: "virtual" }, null)).toBe(GITLESS_COORDINATOR_PROMPT);
		expect(presetPromptForTaskType("coordinator", {}, null)).toBe(COORDINATOR_PROMPT);

		expect(presetPromptForTaskType("coordinator", { gitWorkflow: false }, { coordinatorPrompt: "Mine." })).toBe("Mine.");
	});
});

describe("DEFAULT_PR_REVIEW_PROMPT", () => {
	// The half of a review task's board identity that only the agent can produce.
	// dev3 names the card at creation; the verdict and the counts cannot be known
	// before the review is done, so they have to be asked for here.
	it("asks for a merge-verdict overview with counts, ranking findings in the same three buckets", () => {
		expect(DEFAULT_PR_REVIEW_PROMPT).toContain("dev3 overview set");
		expect(DEFAULT_PR_REVIEW_PROMPT).toContain("Safe to merge");
		expect(DEFAULT_PR_REVIEW_PROMPT).toContain("Merge after fixes");
		expect(DEFAULT_PR_REVIEW_PROMPT).toContain("Do not merge");
		expect(DEFAULT_PR_REVIEW_PROMPT).toMatch(/counts are numbers/);
		expect(DEFAULT_PR_REVIEW_PROMPT).toMatch(/Under 500 characters/);

		expect(DEFAULT_PR_REVIEW_PROMPT).toContain("blocker, worth fixing,");
		expect(DEFAULT_PR_REVIEW_PROMPT).toContain("nitpick");
		expect(DEFAULT_PR_REVIEW_PROMPT).toContain("`file:line`");
	});

	// The agent owns the title too, not just the overview: dev3's creation-time
	// title is a draft built from the PR's own words, and only the agent has read
	// the diff. A prompt that said "fix it if it looks wrong" got that backwards.
	it("has the agent replace dev3's draft title with the spelled-out shape, branch name when there is no PR", () => {
		expect(DEFAULT_PR_REVIEW_PROMPT).toContain("dev3 task update --title");
		expect(DEFAULT_PR_REVIEW_PROMPT).toContain(
			"Review of #<PR number> from <the author, a readable name> about <what it changes, five words>",
		);
		expect(DEFAULT_PR_REVIEW_PROMPT).toMatch(/Review of #493 from Arseny Pavlenko about pin tmux/);

		expect(DEFAULT_PR_REVIEW_PROMPT).toMatch(/DRAFT title/);
		expect(DEFAULT_PR_REVIEW_PROMPT).toMatch(/Treat it as a draft and replace it/);
		expect(DEFAULT_PR_REVIEW_PROMPT).toMatch(/neither is optional/);

		expect(DEFAULT_PR_REVIEW_PROMPT).toMatch(/No pull request\?.*branch name/s);
	});

	it("keeps the review off GitHub in a durable note, English-only", () => {
		expect(DEFAULT_PR_REVIEW_PROMPT).toContain("never on GitHub");
		expect(DEFAULT_PR_REVIEW_PROMPT).toContain("dev3 note add");

		expect(DEFAULT_PR_REVIEW_PROMPT).not.toMatch(/[Ѐ-ӿ]/);
	});
});

describe("reviewTaskTitle", () => {
	it("reads as one scannable sentence, drops clauses it cannot fill and prefers the PR number over the branch", () => {
		expect(reviewTaskTitle({ prNumber: 493, author: "Arseny Pavlenko", topic: "Pin tmux to a vendored keg" }))
			.toBe("Review of #493 from Arseny Pavlenko about Pin tmux to a vendored");

		expect(reviewTaskTitle({ prNumber: 12, author: null, topic: null })).toBe("Review of #12");
		expect(reviewTaskTitle({ branch: "feat/x", author: "Ann", topic: null })).toBe("Review of feat/x from Ann");
		expect(reviewTaskTitle({ prNumber: 12, author: null, topic: "Speed up boot" }))
			.toBe("Review of #12 about Speed up boot");

		expect(reviewTaskTitle({ prNumber: 7, branch: "feat/x" })).toBe("Review of #7");
	});

	// "" is the signal that means "keep whatever title the task already has".
	it("returns nothing when it cannot even name what is under review", () => {
		expect(reviewTaskTitle({})).toBe("");
		expect(reviewTaskTitle({ branch: "  ", author: "Ann", topic: "x" })).toBe("");
	});
});

describe("reviewTitleTopic", () => {
	// A trailing "…" is this repo's marker for a title nobody has written yet, so a
	// condensed topic must never end in one.
	it("spends five words on the change, never ending in the ellipsis or on dangling punctuation", () => {
		expect(reviewTitleTopic("feat(remote): serve the board over a tunnel")).toBe("serve the board over a");
		expect(reviewTitleTopic("fix!: drop the shim")).toBe("drop the shim");
		expect(reviewTitleTopic("Pin tmux to a vendored keg (#493)")).toBe("Pin tmux to a vendored");

		expect(reviewTitleTopic("one two three four five six seven")).not.toMatch(/…$/);

		expect(reviewTitleTopic("fix: show branch-merged dialog only once, respect cancel"))
			.toBe("show branch-merged dialog only once");
		expect(reviewTitleTopic("Rework the parser and the — lexer")).toBe("Rework the parser and the");
	});

	it("survives blank and whitespace-only input", () => {
		expect(reviewTitleTopic(null)).toBe("");
		expect(reviewTitleTopic("   \n ")).toBe("");
		expect(reviewTitleTopic("feat:")).toBe("");
	});
});


describe("board cleanup brief", () => {
	it("does not inherit a coordinator or review override", () => {
		const overrides = { coordinatorPrompt: "Delegate everything", reviewModePrompt: "Review code" };
		expect(presetPromptForTaskType("board-cleanup", overrides, overrides)).toBe(BOARD_CLEANUP_PROMPT);
		expect(presetPromptSourceForTaskType("board-cleanup", overrides, overrides)).toBe("built-in");
	});

	it("keeps inspection passive and evidence-driven, with exact chat approval before destructive dialogs", () => {
		expect(BOARD_CLEANUP_PROMPT).toContain("Scope: this project; all projects ONLY on explicit request");
		expect(BOARD_CLEANUP_PROMPT).toContain("Operations alone grants no wider scope");
		expect(BOARD_CLEANUP_PROMPT).toContain("Audit is read-only: no waking, starting, resuming, spawning, messaging, interrupting or mutating other agents/tasks");
		expect(BOARD_CLEANUP_PROMPT).toContain("Page EVERY open task");
		for (const action of ["COMPLETE:", "CANCEL:", "KEEP:", "INVESTIGATE:"]) expect(BOARD_CLEANUP_PROMPT).toContain(action);
		expect(BOARD_CLEANUP_PROMPT).toContain("Age, silence, review status, local commits, tests and open PRs prove nothing");
		expect(BOARD_CLEANUP_PROMPT).toContain("code PRs merged, no remaining scope/unique work");

		expect(BOARD_CLEANUP_PROMPT).toContain("Get exact task/action approval in chat BEFORE destructive requests");
		expect(BOARD_CLEANUP_PROMPT).toContain("Re-read selected targets, re-check preservation/runtime");
		expect(BOARD_CLEANUP_PROMPT).toContain("stop if changed");
		expect(BOARD_CLEANUP_PROMPT).toContain("Give the report + own durable");
	});
});

describe("COORDINATOR_DIGGING_RULES", () => {
	it("stay out of both briefs: a terminal coordinator reads those and has no `subagent` tool", () => {
		for (const prompt of [COORDINATOR_PROMPT, GITLESS_COORDINATOR_PROMPT]) {
			expect(prompt).not.toContain(COORDINATOR_DIGGING_RULES);
			expect(prompt).not.toMatch(/subagent/i);
		}
	});
});
