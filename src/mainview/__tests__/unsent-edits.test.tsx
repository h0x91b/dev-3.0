/** Text typed into an editor with a Save button, when the page dies: the real store on a real disk. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { UnsentTextStore } from "../../bun/unsent-text";

const request = vi.hoisted(() => ({ listUnsentText: vi.fn(), saveUnsentText: vi.fn() }));
vi.mock("../rpc", () => ({ api: { request }, isElectrobun: false }));
vi.mock("../toast", () => ({ toast: { info: vi.fn() } }));

import { I18nProvider } from "../i18n";
import { _resetUnsentEdits, forgetUnsentEdit, openUnsentEdit, useUnsentEdit } from "../unsent-edits";
import { _resetUnsentText, startUnsentText } from "../unsent-text";

let root = "";
let disk: UnsentTextStore;

/** The page dies without a word, and the next one reads the same disk. */
async function newPage(): Promise<void> {
	_resetUnsentText();
	_resetUnsentEdits();
	await startUnsentText();
}

function editor(owner: string, value: string) {
	const edit = openUnsentEdit(owner, "description", "as saved");
	const view = renderHook(({ text }) => useUnsentEdit(edit, text, "as saved"), { initialProps: { text: edit.left ?? value }, wrapper: I18nProvider });
	return { edit, ...view };
}
const onDisk = (text: string) => waitFor(() => expect(JSON.stringify(disk.list())).toContain(text));

beforeEach(async () => {
	root = mkdtempSync(join(tmpdir(), "unsent-edits-"));
	disk = new UnsentTextStore(root);
	request.listUnsentText.mockImplementation(async () => ({ entries: disk.list() }));
	request.saveUnsentText.mockImplementation(async (params: Parameters<UnsentTextStore["save"]>[0]) => {
		const saved = disk.save(params);
		await disk.written(params.key);
		return saved;
	});
	await newPage();
});
afterEach(() => vi.waitFor(() => rmSync(root, { recursive: true, force: true })));

it("gives every cut-off edit back, each once and only to its own task", async () => {
	editor("t1", "one window");
	editor("t1", "another window");
	await onDisk("one window");
	await onDisk("another window");
	await newPage();
	expect(openUnsentEdit("t2", "description", "as saved").left).toBeNull();
	expect([editor("t1", "").edit.left, editor("t1", "").edit.left].sort()).toEqual(["another window", "one window"]);
	expect(openUnsentEdit("t1", "description", "as saved").left).toBeNull();
});

it("brings nothing back once the edit was saved or cancelled", async () => {
	const { edit } = editor("t1", "half a thought");
	await onDisk("half a thought");
	act(() => forgetUnsentEdit(edit));
	await waitFor(() => expect(disk.list()).toEqual([]));
	await newPage();
	expect(openUnsentEdit("t1", "description", "as saved").left).toBeNull();
});
