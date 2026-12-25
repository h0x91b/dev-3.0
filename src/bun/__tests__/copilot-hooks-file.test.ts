import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COPILOT_CONFIG_FILE, COPILOT_PERMISSIONS_FILE, DEV3_CLI, ensureCopilotCommandApproval, ensureCopilotTrustedFolder, mergeCopilotHooks, updateCopilotConfig, updateCopilotPermissions } from "../../shared/agent-hooks";

const POSIX = { cli: "~/.dev3.0/bin/dev3", posixShell: true } as const;

describe("mergeCopilotHooks", () => {
	it("keeps a foreign hook on the same event and unrelated settings, replacing only dev3's", () => {
		const foreign = { type: "command", bash: "/opt/corp/enforcer --editor github_copilot" };
		const first = mergeCopilotHooks({ theme: "dark", banner: "never", hooks: { preToolUse: [foreign] } }, POSIX);
		const second = mergeCopilotHooks(first, POSIX);

		expect(second).toMatchObject({ theme: "dark", banner: "never" });
		const entries = (second.hooks as Record<string, unknown[]>).preToolUse;
		expect(entries[0]).toEqual(foreign);
		// Re-merging must not stack a second dev3 copy beside the first.
		expect(entries).toHaveLength(2);
	});
});

describe("updateCopilotConfig", () => {
	// A config dev3 cannot parse is Copilot's credential state: losing the trust
	// entry costs one dialog, overwriting the file costs the user their session.
	it("leaves an unparsable config exactly as it found it", () => {
		const home = mkdtempSync(join(tmpdir(), "copilot-home-"));
		const path = join(home, COPILOT_CONFIG_FILE);
		writeFileSync(path, "{ not json at all", "utf-8");

		expect(updateCopilotConfig(home, (c) => ensureCopilotTrustedFolder(c, "/w/t"))).toBe(false);
		expect(readFileSync(path, "utf-8")).toBe("{ not json at all");
	});
});

describe("ensureCopilotCommandApproval", () => {
	const REPO = "/Users/me/src/dev-3.0";

	it("pre-approves the dev3 CLI for the repo idempotently, keeping the user's own approvals and other repos", () => {
		const home = mkdtempSync(join(tmpdir(), "copilot-home-"));
		const add = () => updateCopilotPermissions(home, (p) => ensureCopilotCommandApproval(p, REPO));

		expect(add()).toBe(true);
		expect(add()).toBe(false);

		const written = JSON.parse(readFileSync(join(home, COPILOT_PERMISSIONS_FILE), "utf-8"));
		expect(written.locations[REPO].tool_approvals).toEqual([
			{ kind: "commands", commandIdentifiers: [DEV3_CLI] },
		]);
		{
		const existing = {
			locations: {
				"/other/repo": { tool_approvals: [{ kind: "commands", commandIdentifiers: ["make"] }] },
				[REPO]: { tool_approvals: [{ kind: "commands", commandIdentifiers: ["git"] }] },
			},
		};

		const updated = ensureCopilotCommandApproval(existing, REPO) as typeof existing;

		expect(updated.locations[REPO].tool_approvals[0].commandIdentifiers).toEqual(["git", DEV3_CLI]);
		expect(updated.locations["/other/repo"].tool_approvals[0].commandIdentifiers).toEqual(["make"]);
		}
	});
});

