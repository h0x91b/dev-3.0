import { useSyncExternalStore } from "react";
import { type CoordinatorQuestions, coordinatorQuestions } from "../../shared/coordinator-questions";
import { openTaskPanel, requestTaskDockTabFocus } from "../task-panels/dock-store";

/** What this window keeps about a coordinator's topics, per conversation, and how its chat and Topics panel reach each other. */

export const TOPICS_PANEL_ID = "builtin:topics-panel";

export type TopicFilter = "user" | "agent" | "finished";

export interface TopicView {
	filter: TopicFilter;
	/** The card the user is in; the list keeps its place around it. */
	current: string | null;
	/** Finished topics the user opened into cards. */
	opened: Set<string>;
	/** Long texts and older messages the user unfolded. */
	expanded: Set<string>;
	/** The option picked on a question, by question id. */
	picks: Map<string, number>;
}

const views = new Map<string, TopicView>();
const wanted = new Map<string, string>();
let version = 0;
const onScreen = new Set<string>();
let questionsShow: CoordinatorQuestions = "chat";
const reveals = new Map<string, (entryId: string) => Promise<boolean>>();
const listeners = new Set<() => void>();
const changed = () => {
	version++;
	for (const listener of listeners) listener();
};

export function topicView(taskId: string): TopicView {
	let view = views.get(taskId);
	if (!view) views.set(taskId, (view = { filter: "user", current: null, opened: new Set(), expanded: new Set(), picks: new Map() }));
	return view;
}

export function subscribeTopics(onChange: () => void): () => void {
	listeners.add(onChange);
	return () => listeners.delete(onChange);
}

/** Bumps on every change, so the panel and the chat read the store again. */
export const topicVersion = (): number => version;

export const wantedTopic = (taskId: string): string | null => wanted.get(taskId) ?? null;

/** The topic asked for, once: a later visit of the tab takes no focus. */
export function takeWantedTopic(taskId: string): string | null {
	const key = wanted.get(taskId) ?? null;
	wanted.delete(taskId);
	return key;
}

/** Brings a topic's card forward in the Topics tab, opening the tab (the drawer in a narrow window). */
export function openTopic(taskId: string, key: string): void {
	const view = topicView(taskId);
	view.current = key;
	// The panel picks the list it is on.
	wanted.set(taskId, key);
	openTaskPanel(taskId, TOPICS_PANEL_ID, { reveal: true });
	changed();
}

/** Opens the Topics tab on what waits for the user, whatever it last showed. */
export function openTopicList(taskId: string): void {
	topicView(taskId).filter = "user";
	openTaskPanel(taskId, TOPICS_PANEL_ID, { reveal: true });
	// The chip that asked goes away with the tab on screen; the focus follows the tab.
	requestTaskDockTabFocus(taskId, TOPICS_PANEL_ID);
	changed();
}

export const topicsOnScreen = (taskId: string): boolean => onScreen.has(taskId);
export function setTopicsOnScreen(taskId: string, shown: boolean): void {
	if (onScreen.has(taskId) === shown) return;
	if (shown) onScreen.add(taskId);
	else onScreen.delete(taskId);
	changed();
}

/** `GlobalSettings.coordinatorQuestions`, fed in by App: where a coordinator's questions show. */
export const coordinatorQuestionsNow = (): CoordinatorQuestions => questionsShow;
export const useCoordinatorQuestions = (): CoordinatorQuestions => useSyncExternalStore(subscribeTopics, coordinatorQuestionsNow);
export function setCoordinatorQuestions(value: unknown): void {
	const next = coordinatorQuestions(value);
	if (questionsShow === next) return;
	questionsShow = next;
	changed();
}

/** The chat offers to scroll to a stored message; it answers whether the message was shown. */
export function registerTopicReveal(taskId: string, reveal: (entryId: string) => Promise<boolean>): () => void {
	reveals.set(taskId, reveal);
	return () => {
		if (reveals.get(taskId) === reveal) reveals.delete(taskId);
	};
}
export const revealTopicEntry = (taskId: string, entryId: string): Promise<boolean> => reveals.get(taskId)?.(entryId) ?? Promise.resolve(false);

export function _resetTopicStore(): void {
	views.clear();
	wanted.clear();
	onScreen.clear();
	reveals.clear();
	questionsShow = "chat";
}
