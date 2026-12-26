/** A hung upload holds a finished release back until somebody notices, so it must be stopped and repeated. */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runRepeatedly, transferLimitMs } from "../../../scripts/limited-command";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "dev3-limited-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** An uploader that behaves like `gh release upload --clobber`: `$n` is the attempt, `$D` its world. */
function upload(script: string, options: { repeatHung?: boolean; limitMs?: number } = {}) {
	const body = `D="$1"; echo $$ >> "$D/pids"; n=$(wc -l < "$D/pids" | tr -d ' ')\n${script}`;
	return runRepeatedly("uploading app.zip", "bash", ["-c", body, "bash", dir], { limitMs: 1_000, sleep: async () => {}, log: () => {}, ...options });
}
const pids = () => readFileSync(join(dir, "pids"), "utf8").trim().split("\n").map(Number);

describe.skipIf(process.platform === "win32")("runRepeatedly", () => {
	it("kills a hung upload and repeats it, also when GitHub first refuses the half-made asset", async () => {
		writeFileSync(join(dir, "asset"), "old");
		const outcome = await upload(`case $n in
			1) rm "$D/asset"; exec sleep 60 ;;
			2) echo "HTTP 422: Validation Failed already_exists" >&2; exit 1 ;;
			*) echo new > "$D/asset" ;;
		esac`);
		expect(outcome).toMatchObject({ code: 0, hung: false });
		expect(readFileSync(join(dir, "asset"), "utf8").trim()).toBe("new");
		expect(pids()).toHaveLength(3);
		expect(() => process.kill(pids()[0], 0), "the hung upload is still running").toThrow();
	});

	it("lets a slow upload finish on a later, longer attempt", async () => {
		expect(await upload("exec sleep 1.5")).toMatchObject({ code: 0, hung: false });
		expect(pids()).toHaveLength(2);
	});

	it("fails after a few hung attempts, and repeats neither a refusal nor a call that must not run twice", async () => {
		expect(await upload("exec sleep 60", { limitMs: 300 })).toMatchObject({ code: 1, hung: true, stderr: expect.stringContaining("no end after") });
		expect(pids()).toHaveLength(4);
		rmSync(join(dir, "pids"));
		expect((await upload('echo "HTTP 403: forbidden" >&2; exit 1')).code).toBe(1);
		expect(pids()).toHaveLength(1);
		rmSync(join(dir, "pids"));
		expect((await upload("exec sleep 60", { repeatHung: false })).code).toBe(1);
		expect(pids()).toHaveLength(1);
	}, 15_000);

	it("gives a big file longer than a small one", () => {
		expect(transferLimitMs(600)).toBe(60_000);
		expect(transferLimitMs(205_000_000)).toBe(205_000);
	});
});
