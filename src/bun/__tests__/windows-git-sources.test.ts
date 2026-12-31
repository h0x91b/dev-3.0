import { expect, it, vi } from "vitest";
import { join } from "node:path";
import { ensureGitSources } from "../../../scripts/windows-git-licenses/publish";
import { buildSourceBundle } from "../../../scripts/windows-git-licenses/bundle";
import { runRepeatedly } from "../../../scripts/limited-command";

vi.mock("../../../scripts/windows-git-licenses/bundle", () => ({ buildSourceBundle: vi.fn() }));
vi.mock("../../../scripts/limited-command", () => ({ LIMIT_FLOOR_MS: 1000, runRepeatedly: vi.fn() }));

it("blocks publishing on a failed Git source upload and reuses the first successful upload without transferring it again", async () => {
	let present = false;
	let refuse = true;
	const transfers: string[] = [];
	vi.mocked(buildSourceBundle).mockResolvedValue(join(import.meta.dirname, "windows-git-sources.test.ts"));
	vi.mocked(runRepeatedly).mockImplementation(async (_, command, args) => {
		if (command !== "aws") throw new Error(command);
		if (args[1] === "head-object") return { code: present ? 0 : 1, stdout: '{"ContentLength":123}', stderr: present ? "" : "404", hung: false };
		transfers.push(args[1]);
		present = !refuse;
		return { code: refuse ? 1 : 0, stdout: "", stderr: refuse ? "upload failed" : "", hung: false };
	});
	await expect(ensureGitSources("first")).rejects.toThrow("upload failed");
	refuse = false;
	await ensureGitSources("retry");
	await ensureGitSources("another release");
	expect(transfers).toEqual(["put-object", "put-object"]);
	expect(buildSourceBundle).toHaveBeenCalledTimes(2);
});
