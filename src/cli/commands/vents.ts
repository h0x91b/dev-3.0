import { sendRequest } from "../socket-client";
import { exitError, exitUsage } from "../output";
import type { ParsedArgs } from "../args";
import { rejectUnknownFlags } from "../flag-validation";
import type { VentAgentFamily } from "../../shared/vents";

/** Only dev3's own harness puts a proof in its agents' environment; which chat or task it names stays here. */
function ventAgentFamily(): VentAgentFamily {
	return process.env.DEV3_AGENT_PROOF || process.env.DEV3_CHAT_PROOF ? "dev3 Agent" : "terminal";
}

/**
 * `dev3 vents <name> <markdown>` — file a local, anonymous "vent" about the
 * dev3 platform itself (CLI, skill, tmux, docs). Writes one markdown file under
 * ~/.dev3.0/vents/ for the dev3 maintainer to read. Always available; there is
 * no UI and nothing to turn on.
 *
 * IMPORTANT (for the calling agent): vents are anonymous. Never include code,
 * project paths, task content, user data, or anything app-specific — only
 * platform friction. dev3 adds only its version and the agent family.
 */
export async function handleVents(args: ParsedArgs, socketPath: string): Promise<void> {
	rejectUnknownFlags(args, ["name", "content"]);

	const name = (args.positional[0] || args.flags.name || "").trim();
	const content = (args.positional[1] || args.flags.content || "").trim();

	if (!name || !content) {
		exitUsage('Usage: dev3 vents "short name" "markdown body" (anonymous dev3-platform feedback; no PII, no project specifics)');
	}

	const resp = await sendRequest(socketPath, "vent.add", { name, content, agent: ventAgentFamily() });
	if (!resp.ok) exitError(resp.error || "Failed to record vent");

	const data = resp.data as { fileName?: string; similar?: { titles: string[]; count: number } };
	process.stdout.write(`Vent recorded: ${data.fileName}\n`);
	if (data.similar?.count) {
		process.stdout.write(`Similar recent vents (${data.similar.count}):\n${data.similar.titles.map((title) => `- ${title}\n`).join("")}If yours is the same problem, it is known: do not report it again.\n`);
	}
}
