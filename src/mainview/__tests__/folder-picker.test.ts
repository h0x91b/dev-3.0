import { describe, it, expect } from "vitest";
import { openFolderPicker, subscribeFolderPicker } from "../folder-picker";

describe("folder-picker bridge", () => {
	it("delivers the request to the subscribed host and resolves with the chosen path", async () => {
		const unsubscribe = subscribeFolderPicker((req) => {
			expect(req.options).toEqual({ multi: false });
			req.resolve(["/selected/path"]);
		});
		await expect(openFolderPicker()).resolves.toBe("/selected/path");
		unsubscribe();
	});

	it("queues requests made before a host subscribes and flushes them on subscribe", async () => {
		const pending = openFolderPicker({ initialPath: "/early" });
		const unsubscribe = subscribeFolderPicker((req) => {
			expect(req.options.initialPath).toBe("/early");
			req.resolve(["/early/resolved"]);
		});
		await expect(pending).resolves.toBe("/early/resolved");
		unsubscribe();
	});
});
