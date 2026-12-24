/**
 * Subagents an agent wrote for the user, waiting on their card beside the chat that made them. The host stores what the
 * card shows; adding one names only its id, so what is saved is what was read. An answered one leaves the file.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkKindInput, kindNameKey, MAX_KIND_PROPOSALS, type SubagentKindInput, type SubagentKindProposal } from "../../shared/harness-subagent-kinds";
import { withFileLock } from "../file-lock";

const FILE = "subagent-proposals.json";

/** `dir`: the chat's own data folder. A damaged file holds no cards: only the agent's draft is lost. */
export function readKindProposals(dir: string): SubagentKindProposal[] {
	try {
		const stored = (JSON.parse(readFileSync(join(dir, FILE), "utf8")) as { proposals?: unknown } | null)?.proposals;
		if (!Array.isArray(stored)) return [];
		return stored.flatMap((entry): SubagentKindProposal[] => {
			const checked = checkKindInput(entry?.input, { proposed: true });
			return checked.ok && typeof entry.id === "string" && typeof entry.at === "string" ? [{ id: entry.id, at: entry.at, input: checked.input }] : [];
		});
	} catch {
		return [];
	}
}

function write(dir: string, proposals: SubagentKindProposal[]): void {
	const file = join(dir, FILE);
	if (!proposals.length) return rmSync(file, { force: true });
	const temp = `${file}.${randomUUID()}.tmp`;
	try {
		writeFileSync(temp, JSON.stringify({ proposals }, null, 2), { mode: 0o600 });
		renameSync(temp, file);
	} catch (error) {
		rmSync(temp, { force: true });
		throw error;
	}
}

function locked<T>(dir: string, change: () => Promise<T>): Promise<T> {
	mkdirSync(dir, { recursive: true });
	return withFileLock(join(dir, FILE), change);
}

/** Null when enough cards wait already. A second one of the same name takes the first one's place. */
export async function addKindProposal(dir: string, input: SubagentKindInput): Promise<SubagentKindProposal | null> {
	return locked(dir, async () => {
		const others = readKindProposals(dir).filter((other) => kindNameKey(other.input.name) !== kindNameKey(input.name));
		if (others.length >= MAX_KIND_PROPOSALS) return null;
		const proposal = { id: randomUUID(), at: new Date().toISOString(), input };
		write(dir, [...others, proposal]);
		return proposal;
	});
}

/**
 * Runs the user's answer to one card while no other window can. The card goes only when `answer` says it is settled;
 * null when it was answered already.
 */
export async function settleKindProposal<T extends { ok: boolean }>(dir: string, id: string, answer: (proposal: SubagentKindProposal) => Promise<T>): Promise<T | null> {
	return locked(dir, async () => {
		const proposals = readKindProposals(dir);
		const proposal = proposals.find((entry) => entry.id === id);
		if (!proposal) return null;
		const result = await answer(proposal);
		if (result.ok) write(dir, proposals.filter((entry) => entry.id !== id));
		return result;
	});
}
