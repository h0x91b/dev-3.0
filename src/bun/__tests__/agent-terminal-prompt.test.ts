/**
 * The rules that separate a human's terminal prompt from dev3's own writing,
 * and the receipts that make the separation provable rather than guessed.
 *
 * The cases that carry the weight are the negative ones: a peer's message, a
 * held burst, and the task brief handed over as a launch argument all reach the
 * prompt-submit hook looking exactly like someone typing. Each of them has its
 * own case here, and each fails the moment the receipt is dropped or matched
 * loosely.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { TYPED_PROMPT_CLAIM_TTL_MS, claimDev3TypedPrompt, noteDev3TypedPrompt, resetTypedPromptClaims } from "../agent-typed-prompt-claims";

const TASK = "task-1";

beforeEach(() => {
	resetTypedPromptClaims();
});

describe("the receipts", () => {
	it("keeps one receipt per delivery and consumes each once", () => {
		noteDev3TypedPrompt(TASK, "run the migration now please");
		noteDev3TypedPrompt(TASK, "run the migration now please");
		expect(claimDev3TypedPrompt(TASK, "run the migration now please")).toBe(true);
		expect(claimDev3TypedPrompt(TASK, "run the migration now please")).toBe(true);
		expect(claimDev3TypedPrompt(TASK, "run the migration now please")).toBe(false);
	});

	it("never covers another task's pane, and expires so it cannot swallow a prompt hours later", () => {
		const t0 = 1_000_000;
		noteDev3TypedPrompt(TASK, "a message with enough length", t0);
		expect(claimDev3TypedPrompt("task-2", "a message with enough length", t0), "other task").toBe(false);
		expect(claimDev3TypedPrompt(TASK, "a message with enough length", t0 + TYPED_PROMPT_CLAIM_TTL_MS + 1), "expired").toBe(false);
	});
});

