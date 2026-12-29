/** The user's own subagents and the cards that propose one. Saving arrives only here, from a window, never from the CLI. */
import type { KindSaved, SubagentKindList, SubagentKindProposal } from "../../shared/harness-subagent-kinds";
import { harnessTaskDataDir } from "../../shared/project-storage";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { readKindProposals, settleKindProposal } from "../harness/subagent-kind-proposals";
import { readSubagentKinds, removeSubagentKind, saveSubagentKind } from "../harness/subagent-kind-store";
import { DEV3_HOME } from "../paths";
import { harnessTask } from "./harness-conversation";
import { getPushMessage } from "./shared-pure";
import { OWN_AGENT_NAME } from "../../shared/own-agent-name";

type ChatIds = { projectId: string; taskId: string };

function assertEnabled(): void {
	if (!isOwnHarnessEnabled()) throw new Error(`${OWN_AGENT_NAME} is off`);
}

async function chatDir(ids: ChatIds): Promise<string> {
	assertEnabled();
	return harnessTaskDataDir(DEV3_HOME, (await harnessTask(ids)).project, ids.taskId);
}

const kindsChanged = () => getPushMessage()?.("harnessSubagentKindsChanged", {});

export const harnessSubagentKindHandlers = {
	async getHarnessSubagentKinds(): Promise<SubagentKindList> {
		assertEnabled();
		return readSubagentKinds();
	},
	async saveHarnessSubagentKind(params: { input: unknown; edit?: { id: string; revision: number } }): Promise<KindSaved> {
		assertEnabled();
		const { edit } = params;
		if (edit && (typeof edit.id !== "string" || typeof edit.revision !== "number")) throw new Error("An edit names the subagent and the version it started from");
		const saved = await saveSubagentKind(params.input, edit ? { edit: { id: edit.id, revision: edit.revision } } : {});
		if (saved.ok) kindsChanged();
		return saved;
	},
	async removeHarnessSubagentKind(params: { id: string }): Promise<{ ok: true } | { ok: false; reason: "damaged" }> {
		assertEnabled();
		if (typeof params.id !== "string" || !params.id) throw new Error("Name the subagent to delete");
		const removed = await removeSubagentKind(params.id);
		if (removed.ok) kindsChanged();
		return removed;
	},
	async getHarnessSubagentKindProposals(params: ChatIds): Promise<SubagentKindProposal[]> {
		return readKindProposals(await chatDir(params));
	},
	/** `add` saves the card as it was shown, `edited` what the user made of it, `drop` nothing. Null: it was answered already. */
	async answerHarnessSubagentKindProposal(params: ChatIds & { proposalId: string; answer: { kind: "add" } | { kind: "edited"; input: unknown } | { kind: "drop" } }): Promise<KindSaved | { ok: true; kind: null } | null> {
		const dir = await chatDir(params);
		const { answer, proposalId } = params;
		if (answer?.kind !== "add" && answer?.kind !== "edited" && answer?.kind !== "drop") throw new Error("Say whether to add the subagent");
		const result = await settleKindProposal<KindSaved | { ok: true; kind: null }>(dir, proposalId, async (proposal) =>
			answer.kind === "drop" ? { ok: true, kind: null } : saveSubagentKind(answer.kind === "add" ? proposal.input : answer.input));
		if (result?.ok) {
			if (result.kind) kindsChanged();
			getPushMessage()?.("harnessSubagentKindProposalsChanged", { projectId: params.projectId, taskId: params.taskId, proposals: readKindProposals(dir) });
		}
		return result;
	},
};
