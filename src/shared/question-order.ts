/**
 * Which question to answer first: the highest priority, then the one that has waited longest.
 * decisions/2026/12/27/human-attention-is-the-scarcest-resource.md
 */
import type { HarnessQuestion } from "./harness-conversation";
import { comparePriority } from "./types/task-priority";

/** `questions` as asked, oldest first. */
export const questionOrder = <Q extends Pick<HarnessQuestion, "priority">>(questions: readonly Q[]): Q[] => [...questions].sort((a, b) => comparePriority(a.priority, b.priority));
