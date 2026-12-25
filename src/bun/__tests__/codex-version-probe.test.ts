import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { detectCodexVersion, resetCodexVersionProbe, resetCodexHelpProbe } from "../codex-config";

beforeEach(() => { resetCodexVersionProbe(); resetCodexHelpProbe(); });

afterEach(() => vi.restoreAllMocks());

it("keeps the event loop responsive and kills a version probe that never exits", async () => {
	const kill = vi.fn();
	vi.spyOn(Bun, "spawn").mockReturnValue({
		pid: 0,
		kill,
		exited: new Promise(() => {}),
		stdout: new ReadableStream(),
		stderr: new ReadableStream(),
	} as never);
	const pending = detectCodexVersion();
	expect(pending).toBeInstanceOf(Promise);
	await new Promise<void>((resolve) => setImmediate(resolve));
	expect(kill).not.toHaveBeenCalled();
	expect(await pending).toBeNull();
	expect(kill).toHaveBeenCalledWith(9);
});

