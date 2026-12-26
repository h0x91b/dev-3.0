/** Where a coordinator's questions show: cards above the message field, the Topics tab, or both. */
export const COORDINATOR_QUESTIONS = ["chat", "topics", "both"] as const;
export type CoordinatorQuestions = (typeof COORDINATOR_QUESTIONS)[number];

export const coordinatorQuestions = (value: unknown): CoordinatorQuestions => COORDINATOR_QUESTIONS.find((each) => each === value) ?? "chat";

/** Whether a coordinator's chat has topics: the tab, their tools and the fields its questions carry. */
export const topicsOn = (value: unknown): boolean => coordinatorQuestions(value) !== "chat";
