import { beforeEach, describe, expect, it, vi } from "vitest";

const error = vi.hoisted(() => vi.fn());
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error }) }));
import { withCodeErrorLog } from "../handler-code-errors";

beforeEach(() => error.mockClear());

describe("withCodeErrorLog", () => {
	const frozen = Object.freeze({ notes: Object.freeze(["one"]) }) as unknown as { notes: string[] };
	const handlers = withCodeErrorLog({
		addNote: async (note: string) => { frozen.notes.push(note); },
		addNoteSync: (note: string) => { frozen.notes.push(note); },
		refuse: async () => { throw new Error("Task not found"); },
		echo: async (value: number) => value,
	});

	it("names the action that changed a frozen value, and still fails it", async () => {
		await expect(handlers.addNote("two")).rejects.toThrow(TypeError);
		expect(() => handlers.addNoteSync("two")).toThrow(TypeError);
		expect(error.mock.calls.map(([message, data]) => [message, data.action])).toEqual([
			["Action failed on a code error", "addNote"],
			["Action failed on a code error", "addNoteSync"],
		]);
		expect(error.mock.calls[0][1].stack).toContain("handler-code-errors.test");
	});

	it("leaves results and ordinary refusals alone", async () => {
		await expect(handlers.echo(3)).resolves.toBe(3);
		await expect(handlers.refuse()).rejects.toThrow("Task not found");
		expect(error).not.toHaveBeenCalled();
	});
});
