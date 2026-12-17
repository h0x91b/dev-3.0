import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../rpc", () => ({ api: { request: { resolveTaskPrRef: vi.fn(async () => null) } } }));
vi.mock("../toast", () => ({ toast: { error: vi.fn() } }));

import { openTaskBySeq } from "../task-ref-open";
import { resetUserInputActivity, userInput } from "../user-input-activity";

describe("openTaskBySeq and the user's activity", () => {
	beforeEach(() => resetUserInputActivity());

	it("counts going to a task as work, so a queued agent request waits for quiet again", async () => {
		vi.spyOn(Date, "now").mockReturnValue(1_000);
		await openTaskBySeq({ seq: 7, projectId: "p" }, { t: ((key: string) => key) as never });
		expect(userInput.lastWorkInputAt).toBe(1_000);
	});
});
