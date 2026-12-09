import { renderHook } from "@testing-library/react";
import type { Task } from "../../../shared/types";
import { resetReviewedPrBackfill, useReviewedPrBackfill } from "../useReviewedPrBackfill";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			resolveReviewedPr: vi.fn(),
		},
	},
}));

import { api } from "../../rpc";

const mockedApi = vi.mocked(api, true);

function foreignTask(existingBranch: string | null): Task {
	return { id: "t1", projectId: "p1", existingBranch, foreignCode: true, reviewedPr: null } as unknown as Task;
}

describe("useReviewedPrBackfill", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockedApi.request.resolveReviewedPr.mockResolvedValue(null as never);
		resetReviewedPrBackfill();
	});

	it("asks once per start ref, and again after the task is re-pointed at another branch", () => {
		const { rerender } = renderHook(({ tasks }) => useReviewedPrBackfill(tasks), {
			initialProps: { tasks: [foreignTask("origin/a")] },
		});
		rerender({ tasks: [foreignTask("origin/a")] });
		expect(mockedApi.request.resolveReviewedPr).toHaveBeenCalledTimes(1);

		rerender({ tasks: [foreignTask("origin/b")] });
		expect(mockedApi.request.resolveReviewedPr).toHaveBeenCalledTimes(2);

		rerender({ tasks: [foreignTask("origin/a")] });
		expect(mockedApi.request.resolveReviewedPr).toHaveBeenCalledTimes(3);
	});

	it("asks again when a task returns to its old ref after the start branch was cleared", () => {
		const { rerender } = renderHook(({ tasks }) => useReviewedPrBackfill(tasks), {
			initialProps: { tasks: [foreignTask("origin/a")] },
		});
		rerender({ tasks: [foreignTask(null)] });
		rerender({ tasks: [foreignTask("origin/a")] });
		expect(mockedApi.request.resolveReviewedPr).toHaveBeenCalledTimes(2);
	});
});
