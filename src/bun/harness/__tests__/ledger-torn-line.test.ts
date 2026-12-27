import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { appendLedger, LEDGER_FILE, readLedger } from "../ledger";

it("keeps the record written after a line another dev3 tore, also right after a whole line of its own", () => {
	const dir = mkdtempSync(join(tmpdir(), "dev3-ledger-"));
	const generation = (n: number) => ({ type: "new-conversation" as const, at: "2026-12-27T00:00:00Z", generation: n });
	appendLedger(dir, generation(1));
	appendLedger(dir, generation(2));
	appendFileSync(join(dir, LEDGER_FILE), '{"type":"run-st');
	appendLedger(dir, generation(3));
	expect(readLedger(dir).map((record) => (record as { generation?: number }).generation)).toEqual([1, 2, 3]);
	rmSync(dir, { recursive: true, force: true });
});
