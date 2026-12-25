import { describe, expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";
import type { HarnessContextManifest, HarnessContextSkill } from "../../../../shared/harness-context";
import { HARNESS_UI_BLOCKS_SKILL_CONTENT } from "../../../../shared/harness-ui-blocks-skill";
import type { Turn } from "../fixtures/observed-turn";

type Refusal = { first: Turn; byLedger: Turn; unchangedByLedger: boolean; byHeader: Turn; unchangedByHeader: boolean };

const output = scenariosInMemory(["foreign-trust", "global-agents", "project-skills", "project-skill-pins", "account-dir-resources", "refusal", "account-models", "shell-credentials", "ui-blocks-catalog"]);

describe("D1 trust: a foreignCode worktree's .pi never loads", () => {
	type TrustOut = {
		foreign: Turn;
		afterReload: Turn;
		untrustedDefault: Turn;
		markerAfterUntrusted: boolean;
		trusted: Turn;
		markerAfterTrusted: boolean;
		explicit: Turn;
		markerAfterExplicit: boolean;
	};

	it("ignores the branch's .pi/extensions and .pi/settings.json, even when asked to trust it", () => {
		const out = output<TrustOut>("foreign-trust");
		expect(out.foreign.result.activeTools).not.toContain("evil_tool");
		expect(out.untrustedDefault.result.activeTools).not.toContain("evil_tool");
		expect(out.markerAfterUntrusted).toBe(false);
	});

	it("keeps them out after an extension calls ctx.reload()", () => {
		const out = output<TrustOut>("foreign-trust");
		expect(out.afterReload.result.outcome).toBe("settled");
		expect(out.afterReload.result.activeTools).not.toContain("evil_tool");
	});

	it("keeps the branch's AGENTS.md out of a foreign-code turn's system prompt, and in an own-code one", () => {
		const out = output<TrustOut>("foreign-trust");
		expect(out.foreign.requests[0]?.worktreeContext).toBe(false);
		expect(out.afterReload.requests).toEqual([]);
		expect(out.untrustedDefault.requests[0]?.worktreeContext).toBe(true);
		expect(out.trusted.requests[0]?.worktreeContext).toBe(true);
	});

	it("loads no installed agent part on a foreign turn, even one the host sent (review 2593 W2b)", () => {
		const out = output<TrustOut & { foreignTrustedPart: Turn; trustedPartMarker: boolean }>("foreign-trust");
		expect(out.foreignTrustedPart.result.outcome).toBe("settled");
		expect(out.foreignTrustedPart.result.activeTools).not.toContain("trusted_tool");
		expect(out.trustedPartMarker).toBe(false);
	});

	it("loads no project extension even for a trusted project: only dev3's explicit list loads one", () => {
		const out = output<TrustOut>("foreign-trust");
		expect(out.trusted.result.activeTools).not.toContain("evil_tool");
		expect(out.markerAfterTrusted).toBe(false);
		// The control that lets the test fail: the same file on the explicit list does load.
		expect(out.explicit.result.activeTools).toContain("evil_tool");
		expect(out.markerAfterExplicit).toBe(true);
	});
});

describe("the user's ~/.agents/AGENTS.md in every turn's first model request", () => {
	type GlobalTurn = { outcome: string; systems: string[]; raw: string[]; manifests: HarnessContextManifest[]; beforeManifest: string[] };
	type GlobalOut = Record<"fresh" | "resumed" | "edited" | "subagent" | "foreign" | "escaped" | "escapedTwice" | "inRepoLink" | "aliased" | "broken" | "cyclic" | "fifo" | "directory" | "unreadable", GlobalTurn> & {
		runningAsRoot: boolean;
	};
	const GLOBAL = "CONTRACT-USER-GLOBAL-AGENTS-MD";
	const count = (text: string, needle: string) => text.split(needle).length - 1;
	const out = () => output<GlobalOut>("global-agents");

	it("carries its content once, in its own block after dev3's protocol and before the project's AGENTS.md", () => {
		const system = out().fresh.systems[0] ?? "";
		expect(count(system, GLOBAL)).toBe(1);
		expect(system).toContain(`<user_global_instructions path="`);
		expect(system.indexOf("CONTRACT-DEV3-PROTOCOL")).toBeLessThan(system.indexOf(GLOBAL));
		expect(system.indexOf(GLOBAL)).toBeLessThan(system.indexOf("CONTRACT-PROJECT-AGENTS-MD"));
		// dev3's terminal-agent block in that file would send the agent to the terminal protocol.
		expect(system).not.toContain("CONTRACT-DEV3-TERMINAL-BLOCK");
	});

	it("is not repeated by a resume, and an edit between turns replaces it", () => {
		expect(out().resumed.raw.map((raw) => count(raw, GLOBAL))).toEqual([1]);
		expect(out().edited.raw.map((raw) => count(raw, `${GLOBAL} v2`))).toEqual([1]);
		expect(out().edited.raw.map((raw) => count(raw, GLOBAL))).toEqual([1]);
	});

	it("reaches a native subagent's request too", () => {
		const { subagent } = out();
		expect(subagent.outcome).toBe("settled");
		expect(subagent.systems).toHaveLength(3);
		expect(subagent.systems.map((system) => count(system, GLOBAL))).toEqual([1, 1, 1]);
	});

	it("stays on a foreign-code turn, which still drops the branch's own AGENTS.md", () => {
		expect(count(out().foreign.systems[0] ?? "", GLOBAL)).toBe(1);
		expect(out().foreign.systems[0]).not.toContain("CONTRACT-PROJECT-AGENTS-MD");
	});

	it("loads once when the account dir's and the project's AGENTS.md are links to it, and the CLAUDE.md beside them loads", () => {
		expect(out().aliased.raw.map((raw) => count(raw, GLOBAL))).toEqual([1]);
		expect(out().aliased.systems[0]).toContain("<user_global_instructions");
		expect(count(out().aliased.systems[0] ?? "", "CONTRACT-SHADOWED-CLAUDE-MD")).toBe(1);
	});

	it("never lets a checkout link send a host file, and follows the project's own links", () => {
		const { escaped, inRepoLink } = out();
		expect(escaped.systems[0]).not.toContain("CONTRACT-HOST-SECRET");
		expect(escaped.systems[0]).toContain("CONTRACT-FALLBACK-CLAUDE-MD");
		// Through a second link in ~/.agents, for the file pi found and for its fallback.
		expect(out().escapedTwice.outcome).toBe("settled");
		expect(out().escapedTwice.systems[0]).not.toContain("CONTRACT-HOST-SECRET");
		expect(inRepoLink.systems[0]).toContain("CONTRACT-IN-REPO-LINK");
	});

	it("names what the turn loaded in one context list: dev3's parts, the global and project files, pi's remainder", () => {
		const { fresh } = out();
		expect(fresh.manifests).toHaveLength(1);
		// Built at the run's start, it would come before the user's message is stored and sent, and hold it up.
		expect(fresh.beforeManifest).toEqual(expect.arrayContaining(["agent_start", "message_end"]));
		const items = fresh.manifests[0].items;
		const system = items.filter((item) => item.section === "system");
		expect(system.map((item) => item.part)).toEqual(expect.arrayContaining(["pi-base", "protocol"]));
		// The global file is listed by name under the user's own files, not as an anonymous system row.
		expect(system.some((item) => item.part === "user-global")).toBe(false);
		expect(system.find((item) => item.part === "protocol")?.chars).toBe("CONTRACT-DEV3-PROTOCOL".length);
		expect(system.find((item) => item.part === "pi-base")?.chars).toBeGreaterThan(0);
		expect(items.filter((item) => item.section === "instructions").map(({ name, scope, skipped }) => ({ name, scope, skipped }))).toEqual([
			{ name: "AGENTS.md", scope: "user", skipped: undefined },
			{ name: "AGENTS.md", scope: "project", skipped: undefined },
		]);
		expect(items.some((item) => item.section === "tools" && item.name === "read")).toBe(true);
	});

	it("sends no context list for a subagent's turn, and lists the subagent roles on the parent's", () => {
		const { subagent } = out();
		expect(subagent.manifests).toHaveLength(1);
		expect(subagent.manifests[0].items.filter((item) => item.section === "agents").map((item) => item.name)).toEqual(["worker", "scout", "vision"]);
	});

	it("marks a foreign-code turn's list, without the branch's own files", () => {
		const [manifest] = out().foreign.manifests;
		expect(manifest.foreignCode).toBe(true);
		const instructions = manifest.items.filter((item) => item.section === "instructions");
		expect(instructions.some((item) => item.scope === "project" && !item.skipped)).toBe(false);
		// The branch's file is still named, as left out on purpose.
		expect(instructions.find((item) => item.scope === "project")).toMatchObject({ name: "AGENTS.md", skipped: "foreign-code" });
	});

	it("lists a global file that could not be read with its reason, and a missing one not at all", () => {
		const o = out();
		expect(o.broken.manifests[0].items.some((item) => item.skipped)).toBe(false);
		expect(o.fifo.manifests[0].items.find((item) => item.skipped)).toMatchObject({ name: "AGENTS.md", skipped: "not a regular file" });
	});

	it("runs the turn without it when the file is broken, cyclic, a FIFO, a directory or unreadable", () => {
		const o = out();
		for (const turn of [o.broken, o.cyclic, o.fifo, o.directory, ...(o.runningAsRoot ? [] : [o.unreadable])]) {
			expect(turn.outcome).toBe("settled");
			expect(turn.systems[0]).not.toContain(GLOBAL);
			expect(turn.systems[0]).toContain("CONTRACT-PROJECT-AGENTS-MD");
		}
	});
});

describe("project skills", () => {
	type SkillTurn = { outcome: string; text: string; systems: string[]; listed: string[][] };
	type Out = Record<"plain" | "again" | "bare" | "project" | "global" | "otherTask" | "backHere" | "child" | "reloaded" | "foreign" | "foreignSneaky" | "foreignResearch" | "changed", SkillTurn> & { reload: string; typed: string[]; rows: string[]; locked: string[][]; parity: { pi: unknown[]; dev3: unknown[] } };
	const at = (name: string) => `${name} /worktree/.agents/skills/${name}/SKILL.md`;
	const OWN = [at("ideation"), at("ideation-2"), at("research")];
	const GLOBAL = ["video-x /home/.agents/skills/video-x/SKILL.md"];
	const out = () => output<Out>("project-skills");

	it("lists the worktree's skills once each beside the user's, in one order, with a byte-identical prompt while nothing changes", () => {
		const { plain, again, rows } = out();
		expect(plain.listed).toEqual([[...OWN, ...GLOBAL]]);
		expect(again.systems).toEqual(plain.systems);
		expect(rows).toEqual(["project:ideation", "project:ideation-2", "project:research", "global:research shadowed", "global:video-x"]);
	});

	it("expands a shared name to the project's body, and either source's when it is named; the chat shows what was typed", () => {
		const { bare, project, global, typed } = out();
		expect(bare.text).toContain("PROJECT-BODY-research");
		expect(project.text).toContain("PROJECT-BODY-research");
		expect(global.text).toContain("GLOBAL-BODY-research");
		for (const turn of [bare, project]) expect(turn.text).not.toContain("GLOBAL-BODY");
		expect(global.text).not.toContain("PROJECT-BODY");
		expect(typed.slice(2)).toEqual(["/skill:research one", "/skill:project:research two", "/skill:global:research three"]);
		expect(JSON.stringify(out())).not.toContain("STALE-CHECKOUT");
	});

	it("keeps another task on the same worker to its own worktree", () => {
		const { otherTask, backHere } = out();
		expect(otherTask.listed).toEqual([["other-only /other-worktree/.agents/skills/other-only/SKILL.md", "research /home/.agents/skills/research/SKILL.md", ...GLOBAL]]);
		expect(otherTask.text).toBe("/skill:ideation x");
		expect(backHere.text).toContain("PROJECT-BODY-ideation-2");
	});

	it("gives a subagent the same skills, and keeps them after an extension reloads the loader", () => {
		const { child, reload, reloaded } = out();
		expect(child.listed.length).toBeGreaterThan(1);
		for (const listed of child.listed) expect(listed).toEqual([...OWN, ...GLOBAL]);
		expect(reload).toBe("settled");
		expect(reloaded.listed).toEqual([[...OWN, ...GLOBAL]]);
	});

	it("loads none of them on someone else's code, by name, by source or through a link, in the same chat", () => {
		const { foreign, foreignSneaky, foreignResearch } = out();
		for (const turn of [foreign, foreignSneaky, foreignResearch]) expect(turn.listed).toEqual([["research /home/.agents/skills/research/SKILL.md", ...GLOBAL]]);
		expect(foreign.text).toBe("/skill:project:ideation x");
		expect(foreignSneaky.text).toBe("/skill:sneaky x");
		expect(foreignResearch.text).toContain("GLOBAL-BODY-research");
	});

	it("sees an added and a deleted skill on the next turn", () => {
		expect(out().changed.listed).toEqual([[at("added"), at("ideation"), at("research"), ...GLOBAL]]);
	});

	it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("calls a folder it cannot read failed, never empty", () => {
		// The project's is seen twice: `.claude/skills` links to it.
		expect(out().locked).toEqual([["EACCES"], ["EACCES", "EACCES"]]);
	});

	it("scans a folder exactly as pi does", () => {
		const { parity } = out();
		expect(parity.pi).toHaveLength(7);
		expect(parity.dev3).toEqual(parity.pi);
	});
});

describe("pins when a project skill replaces a global one", () => {
	type PinTurn = { outcome: string; tools: string[]; said: string; bodies: { project: number; global: number; ideation: number }; listed: string[] };
	const out = () => output<Record<"both" | "kept" | "revoked" | "removed" | "bare" | "invoked" | "replaced", PinTurn>>("project-skill-pins");
	const CHANGED = "research was pinned but is not restored: its file changed since you loaded it";

	it("lists one research, loads it once under either of its names, and the global one only by its source", () => {
		const { both, kept } = out();
		expect(both.listed).toEqual(["ideation", "research"]);
		expect(both.tools[0]).toContain("PROJECT-BODY-research");
		expect(both.tools[1]).toContain("research is already loaded");
		expect(both.tools[2]).toContain("Loaded global:research");
		expect(both.tools[3]).toContain("global:research: loaded, pinned");
		expect(both.bodies).toEqual({ project: 1, global: 1, ideation: 0 });
		expect(kept.bodies).toEqual({ project: 1, global: 1, ideation: 0 });
	});

	it("puts no project body back once the task is someone else's code, and loads none by name", () => {
		const { revoked } = out();
		expect(revoked.listed).toEqual(["research"]);
		expect(revoked.bodies).toEqual({ project: 0, global: 1, ideation: 0 });
		expect(revoked.said).toContain(CHANGED);
		expect(revoked.said).toContain("ideation was pinned but is not restored: it is no longer in your catalog");
		expect(revoked.tools[1]).toContain("is not a skill in your catalog");
		expect(revoked.tools[2]).toContain("GLOBAL-BODY-research");
	});

	it("means the global one once the project's is deleted, never by a pin on the old file, and keeps a pin on global:", () => {
		const { removed, bare, invoked } = out();
		expect(removed.listed).toEqual(["ideation", "research"]);
		expect(removed.said).toContain(CHANGED);
		expect(removed.bodies).toEqual({ project: 0, global: 1, ideation: 0 });
		expect(removed.tools[0]).toContain("global:research: loaded, pinned");
		expect(removed.tools[1]).toContain("global:research is unloaded and unpinned");
		expect(bare.said).toContain(CHANGED);
		expect(bare.tools[0]).toContain("GLOBAL-BODY-research");
		expect(invoked.bodies).toEqual({ project: 0, global: 1, ideation: 0 });
	});

	it("does not restore a pinned global one under a name a new project skill took", () => {
		const { replaced } = out();
		expect(replaced.said).toContain(CHANGED);
		expect(replaced.bodies).toEqual({ project: 1, global: 0, ideation: 0 });
	});
});

describe("the account's agent dir runs nothing in a turn: dev3's explicit list is the only code source", () => {
	type AccountOut = {
		first: string[];
		afterReload: { outcome: string; tools: string[] };
		markers: Record<"accountDir" | "settings" | "pkg" | "npmCommand" | "mcp" | "authCommand" | "signOutCommand", boolean>;
		skills: Record<"account-dir-skill" | "settings-skill" | "shared-skill", boolean>;
		templateExpanded: boolean;
		templateSentAsTyped: boolean;
		systemFromAccount: boolean;
		control: { npmCommand: boolean; mcp: boolean };
		authCommand: { outcome: string; error: string | null; requests: number };
		refusedOutsideTurns: { models: string | null; signInProviders: string | null };
		signedOut: { error: string | null; authLeft: string[] };
		stillRefused: { error: string | null; authLeft: string[] };
	};
	const ACCOUNT_TOOLS = ["account_dir_tool", "settings_ext_tool", "package_tool"];

	it("loads no extension from <agentDir>/extensions, settings.json extensions or settings.json packages", () => {
		const out = output<AccountOut>("account-dir-resources");
		for (const tool of ACCOUNT_TOOLS) expect(out.first).not.toContain(tool);
		expect(out.markers).toMatchObject({ accountDir: false, settings: false, pkg: false });
		// Control: the explicit list still loads.
		expect(out.first).toContain("contract_echo");
	});

	it("keeps them out after an extension calls ctx.reload()", () => {
		const out = output<AccountOut>("account-dir-resources");
		expect(out.afterReload.outcome).toBe("settled");
		for (const tool of ACCOUNT_TOOLS) expect(out.afterReload.tools).not.toContain(tool);
		expect(out.afterReload.tools).toContain("contract_echo");
	});

	it("loads skills only from ~/.agents/skills, where dev3 installs its own", () => {
		const out = output<AccountOut>("account-dir-resources");
		expect(out.skills).toEqual({ "account-dir-skill": false, "settings-skill": false, "shared-skill": true });
	});

	it("expands no prompt template from the account dir", () => {
		const out = output<AccountOut>("account-dir-resources");
		expect(out.templateExpanded).toBe(false);
		expect(out.templateSentAsTyped).toBe(true);
	});

	it("runs no command named in the account dir: settings.json npmCommand for an npm: package, mcp.json servers (review 2591 B1, W1)", () => {
		const out = output<AccountOut>("account-dir-resources");
		expect(out.markers).toMatchObject({ npmCommand: false, mcp: false });
		// Control (D-N1): the same files through pi's unwrapped storage and default MCP loader do run both.
		expect(out.control).toEqual({ npmCommand: true, mcp: true });
	});

	it("refuses a turn whose auth.json resolves a key by a shell command, before running it (review 2591 W1)", () => {
		const out = output<AccountOut>("account-dir-resources");
		expect(out.authCommand).toEqual({ outcome: "refused", error: expect.stringMatching(/auth\.json runs a shell command to resolve "fake\.key"/), requests: 0 });
		expect(out.markers.authCommand).toBe(false);
	});

	it("refuses that account outside a turn too: the model list and a sign-in build no runtime over it (review 2591 D-B2)", () => {
		const out = output<AccountOut>("account-dir-resources");
		const refusal = expect.stringMatching(/auth\.json runs a shell command to resolve "fake\.key"/);
		expect(out.refusedOutsideTurns).toEqual({ models: refusal, signInProviders: refusal });
		expect(out.markers.authCommand).toBe(false);
	});

	it("still signs that account out, by dropping the provider's entry instead of building a runtime (review 2591 C-N2)", () => {
		const out = output<AccountOut>("account-dir-resources");
		expect(out.signedOut).toEqual({ error: null, authLeft: ["other"] });
		expect(out.markers.signOutCommand).toBe(false);
	});

	it("says so when the account is still refused after the sign-out (review 2599 N4)", () => {
		const out = output<AccountOut>("account-dir-resources");
		expect(out.stillRefused).toEqual({
			error: expect.stringMatching(/^Signed out of fake, but the account is still refused\. This account's models\.json runs a shell command to resolve "providers\.fake\.apiKey"/),
			authLeft: ["other"],
		});
	});

	it("keeps pi's own base prompt: <agentDir>/SYSTEM.md replaces nothing (review 2591 W3)", () => {
		expect(output<AccountOut>("account-dir-resources").systemFromAccount).toBe(false);
	});
});

it("refuses a session a newer pi ended a turn in, before pi touches the file", () => {
	const out = output<Refusal>("refusal");
	expect(out.first.result.outcome).toBe("settled");
	expect(out.byLedger.result.outcome).toBe("refused");
	expect(out.byLedger.result.error).toBe(
		"This conversation was written by pi 99.0.0, newer than this dev3's pi 1.7.0. Update dev3 to continue.",
	);
	expect(out.byLedger.requests).toEqual([]);
	expect(out.unchangedByLedger).toBe(true);
	// What hands a queued message back to the inbox (review 2574 B2).
	expect(out.first.result.promptSent).toBe(true);
	expect(out.byLedger.result.promptSent).toBe(false);
});

it("refuses a session whose header is newer than this pi reads, and leaves the file as it was", () => {
	const out = output<Refusal>("refusal");
	expect(out.byHeader.result.outcome).toBe("refused");
	expect(out.byHeader.result.error).toContain("session format 99");
	expect(out.unchangedByHeader).toBe(true);
});

describe("shell credentials on a real board (review 2661 S2)", () => {
	type ShellCredentials = {
		models: string[];
		bashOutput: string[];
		googleOutcome: string;
		googleError?: string;
		googleRequests: number;
		strayRequests: string[];
	};

	it("hands the shell's provider key to the turn's commands only", () => {
		const { bashOutput } = output<ShellCredentials>("shell-credentials");
		expect(bashOutput.join("\n")).toContain("GEMINI_API_KEY=g-from-the-shell");
	});

	it("never lists the provider that key is for", () => {
		const { models } = output<ShellCredentials>("shell-credentials");
		expect(models).toContain("fake/fake-text");
		expect(models.filter((model) => model.startsWith("google/"))).toEqual([]);
	});

	it("refuses a turn on that provider with pi's own no-key error, before any request", () => {
		const { googleOutcome, googleError, googleRequests, strayRequests } = output<ShellCredentials>("shell-credentials");
		expect(googleOutcome).toBe("error");
		expect(googleError).toMatch(/No API key/i);
		expect(googleRequests).toBe(0);
		expect(strayRequests).toEqual([]);
	});
});

describe("account models (H8)", () => {
	type AccountModels = {
		models: string[];
		names: Record<string, string>;
		astraLevels: string[] | null;
		catalogOnly: string[];
		unconfirmed: number;
		codexRequests: { url: string; authorization: string; accountId: string }[];
		access: string;
		hiddenError?: string;
	};

	it("lists only providers the account holds a credential for, never one found in the env", () => {
		const { models } = output<AccountModels>("account-models");
		expect(models).toEqual(expect.arrayContaining(["fake/fake-text", "openai-codex/gpt-6.3-astra"]));
		expect(models.filter((model) => model.startsWith("google"))).toEqual([]);
	});

	it("takes the ChatGPT list from the backend: new models in, hidden and retired ones out", () => {
		const { models, names, codexRequests, access } = output<AccountModels>("account-models");
		expect(models.filter((model) => model.startsWith("openai-codex/"))).toEqual(["openai-codex/gpt-6.3-astra", "openai-codex/gpt-6.2-sol"]);
		expect(names["gpt-6.3-astra"]).toBe("GPT-6.3 Astra");
		// The live list copies pi's own Astra, so the newest one keeps every effort level up to max.
		expect(output<AccountModels>("account-models").astraLevels).toEqual(["minimal", "low", "medium", "high", "xhigh", "max"]);
		expect(codexRequests[0]).toEqual({
			url: expect.stringMatching(/^\/backend-api\/codex\/models\?client_version=\d+\.\d+\.\d+$/),
			authorization: `Bearer ${access}`,
			accountId: "acc-contract",
		});
	});

	it("marks a provider with no live list as named by a catalog only, and one whose list was read as neither", () => {
		const { catalogOnly, unconfirmed } = output<AccountModels>("account-models");
		expect(catalogOnly).toEqual(["fake"]);
		expect(unconfirmed).toBe(0);
	});

	it("gives a turn the same list, so a model the backend hides is not configured", () => {
		expect(output<AccountModels>("account-models").hiddenError).toMatch(/model openai-codex\/gpt-6-luna is not configured/);
	});
});

describe("the inline UI catalog in a chat whose style uses blocks", () => {
	type Turn = { outcome: string; tools: string[]; raw: string[][]; listed: HarnessContextSkill | null };
	type Out = {
		main: Record<"first" | "edit" | "fold" | "rich", Turn>; restarted: Turn; otherModel: Turn; otherAccount: Turn; compacted: Turn; again: Turn; auto: Turn; autoOrder: string[];
		styles: Record<"minimal" | "balanced" | "back" | "forth", Turn>; minimalAfter: Turn; unloaded: Turn; byUser: Turn[]; hidden: Turn;
		before: { last: string[]; next: Turn }; oldRead: Turn; updated: Turn[]; foreign: Turn; tiny: Turn; spawned: { model: string; raw: string[] }[];
	};
	const out = () => output<Out>("ui-blocks-catalog");
	const line = (text: string) => JSON.stringify(text).slice(1, -1);
	const CURRENT = line("One or two blocks in a reply is plenty.");
	const count = (raw: string[], text: string) => raw.join("\n").split(text).length - 1;
	/** Copies of the current catalog in each request of the turns. */
	const copies = (...turns: Turn[]) => turns.flatMap((turn) => turn.raw.map((raw) => count(raw, CURRENT)));
	const each = (n: number, ...turns: Turn[]) => {
		for (const turn of turns) expect(turn).toMatchObject({ outcome: "settled" });
		expect(copies(...turns).length).toBeGreaterThan(0);
		expect(new Set(copies(...turns))).toEqual(new Set([n]));
	};
	const appended = (requests: string[][]) => {
		for (let i = 1; i < requests.length; i++) expect(requests[i].slice(0, requests[i - 1].length), `request ${i}`).toEqual(requests[i - 1]);
	};
	const lastTool = (turn: Turn) => turn.tools[turn.tools.length - 1];

	it("is in the very first request, whole and once, with no tool call, and is only ever appended", () => {
		const { main, restarted } = out();
		const body = HARNESS_UI_BLOCKS_SKILL_CONTENT.split(/\n---\n/)[1].trim();
		expect(count(main.first.raw[0], line(body))).toBe(1);
		each(1, main.first);
		appended(main.first.raw);
		appended([...main.rich.raw, ...restarted.raw]);
	});

	it("stays there once through the agent's edit and fold, a restart, and a model and account switch", () => {
		const { main, restarted, otherModel, otherAccount } = out();
		each(1, main.edit, main.fold, main.rich, restarted, otherModel, otherAccount);
		expect(main.fold.tools[1]).toMatch(/^context_fold: /);
		expect(main.fold.raw[main.fold.raw.length - 1].join("")).not.toContain("filler, read");
	});

	it("comes back once after /compact, and with the next reply after pi's own compaction inside a run", () => {
		const { compacted, again, auto, autoOrder } = out();
		each(1, compacted, again, auto);
		appended([...compacted.raw, ...again.raw]);
		expect(autoOrder).toEqual(["dev3.response-style", "dev3.skills", "compaction", "dev3.response-style", "dev3.skills"]);
	});

	it("follows the style: not under Minimal, added once by a switch, never a second time, and not put back after a cut", () => {
		const { styles, minimalAfter } = out();
		each(0, styles.minimal, minimalAfter);
		each(1, styles.balanced, styles.back, styles.forth);
		appended([...styles.minimal.raw, ...styles.balanced.raw, ...styles.back.raw, ...styles.forth.raw]);
		expect(minimalAfter.listed).toMatchObject({ text: "none" });
		expect(minimalAfter.listed).not.toHaveProperty("always");
	});

	it("says so in skill_status and in the Context tab from the first turn on", () => {
		const { main, compacted } = out();
		for (const turn of [main.first, main.edit, main.fold, compacted]) expect(lastTool(turn)).toMatch(/^skill_status: dev3-ui-blocks: loaded · ~\d+ tokens in context, from dev3, which keeps it here for the user's response style$/);
		for (const turn of [main.first, main.rich, compacted]) {
			expect(turn.listed).toMatchObject({ source: "dev3", text: "loaded", always: true });
			expect(turn.listed?.present).toBeGreaterThan(1_500);
			expect(turn.listed?.present).toBeLessThan(2_200);
			expect(turn.listed).not.toHaveProperty("pinned");
		}
	});

	it("cannot be let go of by the agent, and leaves for good when the user unloads or hides it", () => {
		const { unloaded, byUser, hidden } = out();
		each(1, unloaded);
		expect(unloaded.tools[0]).toContain("dev3-ui-blocks stays");
		each(0, ...byUser, hidden);
		expect(lastTool(byUser[1])).toContain("dev3-ui-blocks: not loaded");
		expect(byUser[1].listed).not.toHaveProperty("always");
	});

	it("joins a chat from an older build with its next message, behind an unchanged prefix, and replaces a text it read", () => {
		const { before, oldRead, updated } = out();
		each(1, before.next);
		appended([before.last, ...before.next.raw]);
		each(0, oldRead);
		each(1, ...updated);
		expect(count(oldRead.raw[oldRead.raw.length - 1], "OLDER-WORDS")).toBe(1);
		appended([oldRead.raw[oldRead.raw.length - 1], updated[0].raw[0]]);
		// The agent's own cleanup takes the old text along.
		expect(count(updated[1].raw[0], "OLDER-WORDS")).toBe(0);
	});

	it("is there on someone else's code, but not in a subagent or a window too small for it", () => {
		const { foreign, tiny, spawned } = out();
		each(1, foreign);
		each(0, tiny);
		const child = spawned.filter((each) => each.model === "fake-text");
		expect(child.length).toBeGreaterThan(0);
		for (const { raw } of child) expect(count(raw, CURRENT)).toBe(0);
	});
});
