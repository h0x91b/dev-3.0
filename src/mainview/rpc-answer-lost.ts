/** The request left, but its answer never came: the host may or may not have done it. A refusal is a plain Error. */
export class AnswerLostError extends Error {}
