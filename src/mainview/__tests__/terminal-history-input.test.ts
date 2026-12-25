import { describe, expect, it } from "vitest";
import { keyTypesText } from "../terminal-history-input";

const key = (init: Partial<Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey">>) =>
	({ key: "", metaKey: false, ctrlKey: false, altKey: false, ...init });

describe("keyTypesText", () => {
	it.each(["a", "Enter"])("treats %j as text", (name) => {
		expect(keyTypesText(key({ key: name }))).toBe(true);
	});

	it.each(["Escape", "q"])("leaves %j to tmux history", (name) => {
		expect(keyTypesText(key({ key: name }))).toBe(false);
	});

	it("leaves modified keys to tmux history", () => {
		expect(keyTypesText(key({ key: "c", ctrlKey: true }))).toBe(false);
		expect(keyTypesText(key({ key: "f", altKey: true }))).toBe(false);
		expect(keyTypesText(key({ key: "v", metaKey: true }))).toBe(false);
	});
});

