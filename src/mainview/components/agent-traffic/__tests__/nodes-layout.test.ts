import type { AgentMessageLogRow } from "../../../../shared/agent-message-log";
import type { Task, TaskOrigin } from "../../../../shared/types";
import { layoutTraffic } from "../nodes-layout";
import { trafficNodes, trafficRecords } from "../traffic-model";

const PROJECT = "proj-1";
const NOW = Date.parse("2026-12-28T12:00:00.000Z");

function makeTask(
	id: string,
	seq: number,
	opts: { taskType?: Task["taskType"]; origin?: TaskOrigin } = {},
): Task {
	return {
		id,
		projectId: PROJECT,
		seq,
		title: `Task ${seq}`,
		description: "",
		status: "in-progress",
		baseBranch: "main",
		branchName: `feat/t-${seq}`,
		worktreePath: `/tmp/wt-${seq}`,
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		createdAt: new Date(NOW).toISOString(),
		updatedAt: new Date(NOW).toISOString(),
		...opts,
	};
}

function makeRow(from: Task, to: Task, offsetMs = 0): AgentMessageLogRow {
	return {
		v: 1,
		at: new Date(NOW + offsetMs).toISOString(),
		fromTaskId: from.id,
		fromSeq: from.seq,
		fromTitle: from.title,
		fromProjectId: from.projectId,
		toTaskId: to.id,
		toSeq: to.seq,
		toTitle: to.title,
		toProjectId: to.projectId,
		kind: "immediate",
		body: "msg",
		bodyKind: "text",
		status: "delivered",
	};
}

function overlaps(
	a: { x: number; y: number; width: number; height: number },
	b: { x: number; y: number; width: number; height: number },
): boolean {
	return (
		a.x < b.x + b.width &&
		a.x + a.width > b.x &&
		a.y < b.y + b.height &&
		a.y + a.height > b.y
	);
}

describe("layoutTraffic per-coordinator trees", () => {
	it("places each coordinator in its own side-by-side tree by lineage and message fallback", () => {
		const coordA = makeTask("c-a", 1, { taskType: "coordinator" });
		const coordB = makeTask("c-b", 2, { taskType: "coordinator" });
		const childA1 = makeTask("w-a1", 3, {
			origin: { kind: "task", taskId: coordA.id, projectId: PROJECT },
		});
		const grandChildA = makeTask("w-a2", 4, {
			origin: { kind: "task", taskId: childA1.id, projectId: PROJECT },
		});
		// User-created worker that only converses with coordB: falls back to message partner.
		const workerB = makeTask("w-b1", 5, { origin: { kind: "user" } });

		const rows = [
			makeRow(coordA, childA1, 1000),
			makeRow(childA1, grandChildA, 2000),
			makeRow(coordB, workerB, 3000),
		];
		const tasks = [coordA, coordB, childA1, grandChildA, workerB];
		const scene = layoutTraffic(trafficNodes(tasks, rows), trafficRecords(rows));

		const byId = new Map(scene.placed.map((p) => [p.node.id, p]));
		const pA = byId.get(coordA.id)!;
		const pB = byId.get(coordB.id)!;
		const pA1 = byId.get(childA1.id)!;
		const pA2 = byId.get(grandChildA.id)!;
		const pB1 = byId.get(workerB.id)!;

		// Coordinators sit side by side on the top tier, not stacked vertically.
		expect(pA.y).toBe(pB.y);
		expect(pB.x).toBeGreaterThan(pA.x + pA.width);

		// Tree A's workers sit to the left of Tree B's worker, under their own coordinator.
		expect(Math.max(pA1.x + pA1.width, pA2.x + pA2.width)).toBeLessThan(pB1.x);
		expect(pA1.y).toBeGreaterThan(pA.y);
		expect(pB1.y).toBeGreaterThan(pB.y);

		// No two placed cards overlap.
		for (let i = 0; i < scene.placed.length; i++) {
			for (let j = i + 1; j < scene.placed.length; j++) {
				expect(overlaps(scene.placed[i], scene.placed[j])).toBe(false);
			}
		}
	});

	it("keeps cross-tree connecting wires routed between coordinators and across trees", () => {
		const coordA = makeTask("c-a", 1, { taskType: "coordinator" });
		const coordB = makeTask("c-b", 2, { taskType: "coordinator" });
		const coordC = makeTask("c-c", 3, { taskType: "coordinator" });
		const childA = makeTask("w-a", 4, {
			origin: { kind: "task", taskId: coordA.id, projectId: PROJECT },
		});
		const childC = makeTask("w-c", 5, {
			origin: { kind: "task", taskId: coordC.id, projectId: PROJECT },
		});

		// Cross-tree edges: coordA <-> coordC (spanning over coordB) and childA <-> coordB.
		const rows = [
			makeRow(coordA, childA, 1000),
			makeRow(coordC, childC, 2000),
			makeRow(coordA, coordC, 3000),
			makeRow(childA, coordB, 4000),
		];
		const tasks = [coordA, coordB, coordC, childA, childC];
		const scene = layoutTraffic(trafficNodes(tasks, rows), trafficRecords(rows));

		// Every distinct message pair produces a routed wire.
		expect(scene.edges).toHaveLength(4);
		for (const edge of scene.edges) {
			expect(edge.points.length).toBeGreaterThanOrEqual(2);
		}
	});

	it("places standalone workers in their own cluster beside coordinator trees without overlap", () => {
		const coordA = makeTask("c-a", 1, { taskType: "coordinator" });
		const coordB = makeTask("c-b", 2, { taskType: "coordinator" });
		const childA = makeTask("w-a", 3, {
			origin: { kind: "task", taskId: coordA.id, projectId: PROJECT },
		});
		const childB = makeTask("w-b", 4, {
			origin: { kind: "task", taskId: coordB.id, projectId: PROJECT },
		});
		const lone1 = makeTask("w-lone1", 5);
		const lone2 = makeTask("w-lone2", 6);

		const rows = [
			makeRow(coordA, childA, 1000),
			makeRow(coordB, childB, 2000),
			makeRow(lone1, lone2, 3000),
		];
		const tasks = [coordA, coordB, childA, childB, lone1, lone2];
		const scene = layoutTraffic(trafficNodes(tasks, rows), trafficRecords(rows));

		expect(scene.placed).toHaveLength(6);
		const byId = new Map(scene.placed.map((p) => [p.node.id, p]));
		expect(byId.get(lone1.id)!.x).toBeGreaterThan(byId.get(childB.id)!.x + byId.get(childB.id)!.width);
		for (let i = 0; i < scene.placed.length; i++) {
			for (let j = i + 1; j < scene.placed.length; j++) {
				expect(overlaps(scene.placed[i], scene.placed[j])).toBe(false);
			}
		}
	});

	it("restores the single stacked-coordinator layout when splitByCoordinator is false", () => {
		const coordA = makeTask("c-a", 1, { taskType: "coordinator" });
		const coordB = makeTask("c-b", 2, { taskType: "coordinator" });
		const childA = makeTask("w-a", 3, {
			origin: { kind: "task", taskId: coordA.id, projectId: PROJECT },
		});
		const childB = makeTask("w-b", 4, {
			origin: { kind: "task", taskId: coordB.id, projectId: PROJECT },
		});
		const rows = [makeRow(coordA, childA, 1000), makeRow(coordB, childB, 2000)];
		const tasks = [coordA, coordB, childA, childB];

		const stacked = layoutTraffic(trafficNodes(tasks, rows), trafficRecords(rows), {
			splitByCoordinator: false,
		});
		const byId = new Map(stacked.placed.map((p) => [p.node.id, p]));
		expect(stacked.hasMultipleCoordinators).toBe(true);
		expect(byId.get(coordA.id)!.x).toBe(byId.get(coordB.id)!.x);
		expect(byId.get(coordB.id)!.y).toBeGreaterThan(byId.get(coordA.id)!.y);

		const singleCoord = layoutTraffic(
			trafficNodes([coordA, childA], [makeRow(coordA, childA, 1000)]),
			trafficRecords([makeRow(coordA, childA, 1000)]),
		);
		expect(singleCoord.hasMultipleCoordinators).toBe(false);
	});

	it("keeps a card in the first coordinator that wrote to it across later messages and narrower windows", () => {
		const coordA = makeTask("c-a", 1, { taskType: "coordinator" });
		const coordB = makeTask("c-b", 2, { taskType: "coordinator" });
		const worker = makeTask("w-1", 3, { origin: { kind: "user" } });
		const peer = makeTask("w-2", 4, { origin: { kind: "user" } });
		const childB = makeTask("w-b", 5, {
			origin: { kind: "task", taskId: coordB.id, projectId: PROJECT },
		});

		// worker -> coordB is earlier, but wrong direction (must not claim worker).
		// coordA -> worker at +1000ms is the first coordinator -> worker message.
		// Later higher-volume messages from coordB (+2000..+4000ms) must not move worker.
		// peer receives its first message from worker (+2500ms) before 3 messages from childB (+3500..+4500ms).
		const fullHistory = [
			makeRow(worker, coordB, 500),
			makeRow(coordA, worker, 1000),
			makeRow(coordB, worker, 2000),
			makeRow(worker, peer, 2500),
			makeRow(coordB, worker, 3000),
			makeRow(childB, peer, 3500),
			makeRow(coordB, worker, 4000),
			makeRow(childB, peer, 4200),
			makeRow(childB, peer, 4500),
			makeRow(coordA, coordB, 4600),
		];
		// Narrower time window excludes coordA -> worker (+1000ms), containing only later coordB traffic.
		const narrowWindow = fullHistory.filter((row) => Date.parse(row.at) >= NOW + 2000);
		const tasks = [coordA, coordB, worker, peer, childB];

		const fullScene = layoutTraffic(trafficNodes(tasks, fullHistory), trafficRecords(fullHistory), {
			historyRecords: trafficRecords(fullHistory),
		});
		const narrowScene = layoutTraffic(trafficNodes(tasks, narrowWindow), trafficRecords(narrowWindow), {
			historyRecords: trafficRecords(fullHistory),
		});

		for (const scene of [fullScene, narrowScene]) {
			const byId = new Map(scene.placed.map((p) => [p.node.id, p]));
			const pB = byId.get(coordB.id)!;
			const pWorker = byId.get(worker.id)!;
			const pPeer = byId.get(peer.id)!;
			const pChildB = byId.get(childB.id)!;
			// Both worker and peer stay in coordA's tree (strictly left of coordB's tree).
			expect(Math.max(pWorker.x + pWorker.width, pPeer.x + pPeer.width)).toBeLessThan(pChildB.x);
			expect(pWorker.x).toBeLessThan(pB.x);
		}
	});
});
