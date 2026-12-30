/** `dev3 subagent propose`: a dev3 Agent chat shows the user a subagent it wrote. It never saves one. */
import { harnessConversationKey } from "../../shared/harness-chats";
import { checkKindInput, KIND_INSTRUCTIONS_MAX, KIND_NAME_MAX, KIND_PROPOSAL_REFUSED_PREFIX, KIND_WHEN_MAX, type KindField, type KindProblems, MAX_KIND_PROPOSALS, MAX_SUBAGENT_KINDS } from "../../shared/harness-subagent-kinds";
import { harnessTaskDataDir } from "../../shared/project-storage";
import { addKindProposal, readKindProposals } from "../harness/subagent-kind-proposals";
import { readSubagentKinds } from "../harness/subagent-kind-store";
import { provenDev3Agent, sendingChatId } from "../harness-sender";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { DEV3_HOME } from "../paths";
import { liveStorage } from "../project-storage-live";
import { getPushMessage } from "../rpc-handlers/shared-pure";
import type { Handler } from "./shared";
import { resolveTaskAcrossProjects } from "./task-resolution";
import { OWN_AGENT_FULL_NAME } from "../../shared/own-agent-name";

const refused = (why: string) => new Error(`${KIND_PROPOSAL_REFUSED_PREFIX}${why}`);

const FIELD_HELP: Record<KindField, string> = {
	name: `--name: 2 to ${KIND_NAME_MAX} letters, digits, spaces, "-" or "_", not worker, scout or vision, and not one the user already has`,
	when: `--when: one sentence of at most ${KIND_WHEN_MAX} characters, with no invisible characters`,
	access: "--access: read, images or write",
	instructions: `the instructions: at most ${KIND_INSTRUCTIONS_MAX} characters, with nothing hidden from the user (invisible characters, long blank gaps)`,
	choice: "a proposal names no model: the user picks one",
};

const problemText = (problems: KindProblems) => `Nothing was shown to the user. Fix ${(Object.keys(problems) as KindField[]).map((field) => FIELD_HELP[field]).join("; ")}.`;

export const subagentKindCommandHandlers: Record<string, Handler> = {
	"subagentKind.propose": async (params) => {
		const ref = typeof params.sourceTaskId === "string" ? params.sourceTaskId.trim() : "";
		const caller = ref && isOwnHarnessEnabled() ? await resolveTaskAcrossProjects(ref) : null;
		const chatId = caller ? sendingChatId(caller.task, params) : undefined;
		if (!caller || params.sourceSubagent === true || (!chatId && !provenDev3Agent(caller.task, params))) {
			throw refused(`Only a chat with ${OWN_AGENT_FULL_NAME.en}, may propose a subagent, never a subagent or a terminal agent. The user can add one in Settings → Agents.`);
		}
		const { project, task } = caller;
		if (task.foreignCode) throw refused("This task runs someone else's code, so it may not propose a subagent. The user can add one in Settings → Agents.");
		const list = readSubagentKinds();
		if (list.status === "damaged") throw refused("dev3 cannot read the user's list of subagents. Tell them to look in Settings → Agents.");
		if (list.kinds.length + list.unknown.length >= MAX_SUBAGENT_KINDS) throw refused(`The user already has ${MAX_SUBAGENT_KINDS} subagents, the most there may be.`);
		const checked = checkKindInput(
			{ name: params.name, when: params.when, access: params.access ?? "read", instructions: params.instructions, choice: null, projectId: params.thisProject === true ? project.id : null },
			{ proposed: true, others: [...list.kinds, ...list.unknown].map((kind) => kind.name) },
		);
		if (!checked.ok) throw refused(problemText(checked.problems));
		const conversation = harnessConversationKey(task.id, chatId);
		const dir = harnessTaskDataDir(DEV3_HOME, liveStorage(project), conversation);
		const proposal = await addKindProposal(dir, checked.input);
		if (!proposal) throw refused(`${MAX_KIND_PROPOSALS} proposals already wait for the user in this chat. Wait for their answer.`);
		getPushMessage()?.("harnessSubagentKindProposalsChanged", { projectId: project.id, taskId: conversation, proposals: readKindProposals(dir) });
		return { name: checked.input.name, access: checked.input.access };
	},
};
