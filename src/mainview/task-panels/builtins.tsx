import type { Context, Fiber } from "cordis";
import type { BuiltinPlugin } from "../plugins/runtime";
import { ARTIFACT_PANEL_ID, ArtifactPanel } from "./artifact-panel";
import { installHarnessItemTabs } from "./harness-item-panel";
import { isDev3Variant } from "../../shared/dev3-agent";
import { harnessChatId } from "../../shared/harness-chats";
import type { Task } from "../../shared/types";
import { OUTPUT_PANEL_ID, OutputPanel } from "./output-panel";
import { subscribeTaskRuns, taskServerStatus } from "./task-runs";
import { SESSION_PANEL_ID, SessionPanel } from "./session-panel";
import { CONTEXT_PANEL_ID, ContextPanel } from "./context-panel";
import { decisionCount, subscribeDecisionCounts, topicCount, unreadAnswerTopics } from "../harness/decision-count";
import { coordinatorTopics } from "../harness/topics";
import { TOPICS_PANEL_ID, TopicsPanel } from "./topics-panel";
import "./registry";

export const TASK_PANELS_BUILTIN_ID = "builtin:task-panels";

/** A task the built-in agent leads, or its chat added to a terminal agent's task. */
const hasOwnAgentChat = (task: Task | undefined, conversationKey: string) => isDev3Variant(task) || harnessChatId(conversationKey) !== undefined;

export const BUILTIN_TASK_PANELS_PLUGIN: BuiltinPlugin = {
	id: TASK_PANELS_BUILTIN_ID,
	required: true,
	install(ctx: Context): Fiber {
		return ctx.plugin({
			name: TASK_PANELS_BUILTIN_ID,
			inject: ["taskPanels"],
			apply(pluginCtx: Context) {
				// A dev3 task's overview, first: it has no ✕ and opens with the task.
				pluginCtx.taskPanels.register({
					id: SESSION_PANEL_ID,
					order: -10,
					title: (t) => t("sessionPanel.title"),
					component: SessionPanel,
					closable: false,
					openable: hasOwnAgentChat,
					arrangeable: true,
					badge: { count: decisionCount, subscribe: subscribeDecisionCounts, label: (t, count) => t.plural("sessionPanel.waitingBadge", count) },
				});
				// What the newest turn put in the model's context, right after Session.
				pluginCtx.taskPanels.register({
					id: CONTEXT_PANEL_ID,
					order: -5,
					title: (t) => t("contextPanel.title"),
					component: ContextPanel,
					closable: false,
					openable: hasOwnAgentChat,
					arrangeable: true,
				});
				// A coordinator's threads with the user, right after Context.
				pluginCtx.taskPanels.register({
					id: TOPICS_PANEL_ID,
					order: -4,
					title: (t) => t("topics.title"),
					component: TopicsPanel,
					closable: false,
					openable: coordinatorTopics,
					arrangeable: true,
					badge: {
						count: topicCount,
						subscribe: subscribeDecisionCounts,
						label: (t, count) => t.plural("topics.badge", count),
						dot: { count: (taskId) => unreadAnswerTopics(taskId).length, label: (t, count) => t.plural("topics.newAnswers", count) },
					},
				});
				// The viewer closes itself (its own Close), so its tab has no ✕.
				pluginCtx.taskPanels.register({
					id: ARTIFACT_PANEL_ID,
					order: 0,
					title: (t) => t("artifactViewer.regionLabel"),
					component: ArtifactPanel,
					closable: false,
				});
				// A dev3 task's dev servers and scripts. While a server is up its tab stays, to say so; Hide puts the log away.
				pluginCtx.taskPanels.register({
					id: OUTPUT_PANEL_ID,
					order: 10,
					title: (t) => t("taskOutput.title"),
					component: OutputPanel,
					openable: isDev3Variant,
					arrangeable: true,
					// It has its own Hide, and a failed server must stay findable.
					hideable: false,
					closable: (taskId) => taskServerStatus(taskId) === null,
					status: { get: taskServerStatus, subscribe: subscribeTaskRuns, label: (t, status) => t(status === "failed" ? "taskOutput.serverFailed" : "taskOutput.serverRunning") },
					autoWidth: 640,
				});
				// A conversation row (a tool call, its diff) opened as a tab of its own.
				installHarnessItemTabs(pluginCtx);
			},
		});
	},
};
