import { describe, expect, it } from "vitest";
import type { Label, Project, Task } from "../../../shared/types";
import { taskDialogInfo } from "../taskDialogInfo";

const LABEL: Label = { id: "l1", name: "Feature", color: "#84cc16" };

describe("taskDialogInfo", () => {
	it("resolves the info card from a live task + project", () => {
		const task = {
			seq: 42,
			variantIndex: null,
			customTitle: "Do the thing",
			priority: "P1",
			labelIds: ["l1"],
			overview: "agent overview",
		} as Task;
		const project = { id: "p1", name: "dev-3.0", labels: [LABEL] } as Project;

		expect(taskDialogInfo(task, project)).toEqual({
			title: "Do the thing",
			projectId: "p1",
			body: "agent overview",
			seqLabel: "42",
			projectName: "dev-3.0",
			priority: "P1",
			labels: [LABEL],
		});
	});
});
