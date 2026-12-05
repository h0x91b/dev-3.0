import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeCodexDev3Rules } from "../codex-rules-cleanup";

const HEADER = "# Managed by dev3 and rewritten on every start. Put your own rules in another file.";

describe("removeCodexDev3Rules", () => {
	let dir = "";
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	function setup(): string {
		dir = mkdtempSync(join(tmpdir(), "codex-rules-cleanup-"));
		mkdirSync(join(dir, "rules"), { recursive: true });
		return join(dir, "rules", "dev3.rules");
	}

	it("deletes dev3.rules that carries dev3's header and leaves other rule files alone", () => {
		const file = setup();
		writeFileSync(file, `${HEADER}\n\nprefix_rule(pattern=["dev3", "pane", "run"], decision="prompt")\n`);
		writeFileSync(join(dir, "rules", "default.rules"), "mine\n");
		removeCodexDev3Rules(dir);
		expect(existsSync(file)).toBe(false);
		expect(readFileSync(join(dir, "rules", "default.rules"), "utf-8")).toBe("mine\n");
	});

	it("keeps a dev3.rules file the user wrote without dev3's header", () => {
		const file = setup();
		writeFileSync(file, "# my own rules\n");
		removeCodexDev3Rules(dir);
		expect(readFileSync(file, "utf-8")).toBe("# my own rules\n");
	});

	it("does nothing when the file or the rules folder is missing", () => {
		dir = mkdtempSync(join(tmpdir(), "codex-rules-cleanup-"));
		expect(() => removeCodexDev3Rules(dir)).not.toThrow();
		mkdirSync(join(dir, "rules"));
		expect(() => removeCodexDev3Rules(dir)).not.toThrow();
	});
});
