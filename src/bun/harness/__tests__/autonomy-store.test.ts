import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { autonomyOn } from "../../../shared/coordinator-autonomy";
import { readAutonomy, saveAutonomy } from "../autonomy-store";

let dir: string;
let file: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "dev3-autonomy-"));
	file = join(dir, "autonomy.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("keeps a board's own switches apart from all boards, also when they are all off", async () => {
	await saveAutonomy("bank", [], file);
	await saveAutonomy(null, ["details", "course", "look"], file);
	expect(autonomyOn(readAutonomy(file), "bank")).toEqual({ kinds: [], board: true });
	expect(autonomyOn(readAutonomy(file), "shop")).toEqual({ kinds: ["details", "course", "look"], board: false });
	await saveAutonomy("bank", null, file);
	expect(autonomyOn(readAutonomy(file), "bank")).toMatchObject({ board: false });
});

it("gives the coordinator nothing it cannot read", () => {
	expect(readAutonomy(file).all).toEqual(["details", "course"]);
	for (const damaged of ["{", "null", "{\"all\":\"details\"}", "{\"all\":[\"details\"],\"boards\":[]}"]) {
		writeFileSync(file, damaged);
		expect(readAutonomy(file), damaged).toEqual({ all: [], boards: {} });
	}
	writeFileSync(file, JSON.stringify({ all: ["details", "money"], boards: { bank: "all" } }));
	expect(readAutonomy(file)).toEqual({ all: ["details"], boards: { bank: [] } });
});
