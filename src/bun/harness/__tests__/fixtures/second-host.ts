/**
 * Another dev3 process on the same data, run by the `agent-steer` contract scenario while the first one runs the turn:
 *   bun second-host.ts <dev3Home> <project JSON> <task JSON> <messages JSON>
 * It delivers each message through its own `HarnessConversations`, as its scheduler would. It owns no turn and no worker.
 */
import "./exit-with-parent";
import { setOwnHarnessEnabled } from "../../../harness-visibility";
import type { HarnessAgentMessagePart } from "../../../../shared/harness-conversation";
import { type ConversationDeps, HarnessConversations } from "../../conversation";
import { markDev3HostThread } from "../../lock";

markDev3HostThread();
setOwnHarnessEnabled(true);
const [dev3Home, project, task, messages] = process.argv.slice(2);
const conversations = new HarnessConversations({
	dev3Home,
	push: () => {},
	liveTask: async () => JSON.parse(task),
	worker: () => {
		throw new Error("the second host must not start a turn");
	},
} as unknown as ConversationDeps);
for (const { text, origin, id } of JSON.parse(messages) as { text: string; origin: HarnessAgentMessagePart; id: string }[]) {
	conversations.enqueue(JSON.parse(project), JSON.parse(task), text, { origin, id });
}
