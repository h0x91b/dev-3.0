import { expect, it } from "vitest";
import { chooseWindowsGit } from "../windows-git";

it("uses a working system Git first but never silently replaces an explicit Windows Git choice", async () => {
	const system = ["broken", "system"];
	const probe = async (path: string, source: "system" | "builtin") => path === "broken" ? null : { path, source, bash: `${path}/bash.exe` };
	expect((await chooseWindowsGit(undefined, system, "builtin", probe))?.path).toBe("system");
	expect((await chooseWindowsGit("auto", ["broken"], "builtin", probe))?.path).toBe("builtin");
	expect((await chooseWindowsGit("builtin", system, "builtin", probe))?.path).toBe("builtin");
	expect(await chooseWindowsGit("builtin", system, "broken", probe)).toBeNull();
	expect(await chooseWindowsGit("system", ["broken", "BUILTIN"], "builtin", probe)).toBeNull();
});
