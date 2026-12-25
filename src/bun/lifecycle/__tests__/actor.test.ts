import { describe, expect, it } from "vitest";
import { TaskActorRegistry } from "../actor";

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

describe("TaskActorRegistry", () => {
	it("serializes events for one task", async () => {
		const first = deferred<string>();
		const started: string[] = [];
		const actors = new TaskActorRegistry<string, string>(async (_taskId, event) => {
			started.push(event);
			if (event === "first") return first.promise;
			return event;
		});

		const firstResult = actors.dispatch("task-1", "first");
		const secondResult = actors.dispatch("task-1", "second");
		await Promise.resolve();

		expect(started).toEqual(["first"]);
		first.resolve("first-done");
		expect(await firstResult).toBe("first-done");
		expect(await secondResult).toBe("second");
		expect(started).toEqual(["first", "second"]);
	});

	it("rejects queued work when an actor is removed", async () => {
		const first = deferred<string>();
		const actors = new TaskActorRegistry<string, string>(async (_taskId, event) => {
			if (event === "first") return first.promise;
			return event;
		});

		const firstResult = actors.dispatch("task-1", "first");
		const queuedResult = actors.dispatch("task-1", "queued");
		await Promise.resolve();
		actors.delete("task-1");

		await expect(queuedResult).rejects.toThrow("Task actor removed");
		first.resolve("first-done");
		expect(await firstResult).toBe("first-done");
	});
});
