import { afterEach, describe, expect, it, vi } from "vitest";

const spawnMock = vi.hoisted(() => ({
	spawn: vi.fn(),
	spawnSync: vi.fn(),
}));
vi.mock("../spawn", () => spawnMock);
const whichMock = vi.hoisted(() => ({ whichSync: vi.fn<(command: string) => string | null>() }));
vi.mock("../which", () => whichMock);
const fsMock = vi.hoisted(() => ({ existing: new Set<string>() }));
vi.mock("node:fs", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:fs")>()),
	existsSync: (path: string) => fsMock.existing.has(path),
}));

import { openOnWindowsHost, resetWslHostCache } from "../wsl-host";

function exitingWith(code: number) {
	return { exited: Promise.resolve(code) };
}

afterEach(() => {
	resetWslHostCache();
	fsMock.existing.clear();
	spawnMock.spawn.mockReset();
	spawnMock.spawnSync.mockReset();
	whichMock.whichSync.mockReset();
});

describe("openOnWindowsHost", () => {
	it("hands the path to PowerShell through a WSLENV-translated variable, never as an argument", async () => {
		whichMock.whichSync.mockReturnValue("/win/powershell.exe");
		spawnMock.spawn.mockReturnValue(exitingWith(0));
		await openOnWindowsHost("/home/me/a,b c.md");
		const [cmd, opts] = spawnMock.spawn.mock.calls[0] as [string[], { env: Record<string, string> }];
		expect(cmd[0]).toBe("/win/powershell.exe");
		expect(cmd.join(" ")).not.toContain("a,b c.md");
		expect(cmd[cmd.length - 1]).toBe("Invoke-Item -LiteralPath $env:DEV3_OPEN_PATH");
		expect(opts.env.DEV3_OPEN_PATH).toBe("/home/me/a,b c.md");
		expect(opts.env.WSLENV.split(":")).toContain("DEV3_OPEN_PATH/p");
	});

	it("gives up and stops PowerShell when Windows does not answer", async () => {
		vi.useFakeTimers();
		try {
			whichMock.whichSync.mockReturnValue("/win/powershell.exe");
			const kill = vi.fn();
			spawnMock.spawn.mockReturnValue({ exited: new Promise<number>(() => {}), kill });
			const opening = expect(openOnWindowsHost("/x.html")).rejects.toThrow("Windows did not respond");
			await vi.advanceTimersByTimeAsync(15_000);
			await opening;
			expect(kill).toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});
});
