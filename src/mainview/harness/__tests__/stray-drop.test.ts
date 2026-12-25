import { afterEach, describe, expect, it, vi } from "vitest";
import { registerStrayDrop } from "../stray-drop";

const pdf = () => new File(["%PDF-1.4"], "brief.pdf", { type: "application/pdf" });

function fileDrag(type: "dragover" | "drop", target: Element, files: File[] = [pdf()], types = ["Files"]) {
	const event = new Event(type, { bubbles: true, cancelable: true });
	const dataTransfer = { types, files, dropEffect: "move" };
	Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
	target.dispatchEvent(event);
	return { prevented: event.defaultPrevented, dataTransfer };
}

let undo: (() => void)[] = [];
afterEach(() => {
	for (const fn of undo) fn();
	undo = [];
	document.body.innerHTML = "";
});

describe("files dropped outside the chat", () => {
	it("go to the chat on screen instead of vanishing or opening in the browser", () => {
		const sink = vi.fn();
		undo.push(registerStrayDrop(sink));
		const header = document.body.appendChild(document.createElement("header"));
		const over = fileDrag("dragover", header);
		expect(over.prevented).toBe(true);
		expect(over.dataTransfer.dropEffect).toBe("copy");
		const file = pdf();
		expect(fileDrag("drop", header, [file]).prevented).toBe(true);
		expect(sink).toHaveBeenCalledWith([file], "screen");
	});

	it("stop a drop on a dialog without handing it to the chat behind", () => {
		const sink = vi.fn();
		undo.push(registerStrayDrop(sink));
		const dialog = document.body.appendChild(document.createElement("div"));
		dialog.setAttribute("role", "dialog");
		const inside = dialog.appendChild(document.createElement("p"));
		expect(fileDrag("dragover", inside).dataTransfer.dropEffect).toBe("none");
		expect(fileDrag("drop", inside).prevented).toBe(true);
		expect(sink).not.toHaveBeenCalled();
	});

	it("go to the chat registered last, and to none once every chat is gone", () => {
		const first = vi.fn();
		const second = vi.fn();
		const offFirst = registerStrayDrop(first);
		const offSecond = registerStrayDrop(second);
		fileDrag("drop", document.body);
		expect(second).toHaveBeenCalledTimes(1);
		offSecond();
		fileDrag("drop", document.body);
		expect(first).toHaveBeenCalledTimes(1);
		offFirst();
		expect(fileDrag("drop", document.body).prevented).toBe(false);
		expect(first).toHaveBeenCalledTimes(1);
	});
});
