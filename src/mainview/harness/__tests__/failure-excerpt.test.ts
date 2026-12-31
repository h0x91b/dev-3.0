import { expect, it } from "vitest";
import { failureExcerpt } from "../failure-excerpt";

it("distinguishes a missing shell from a command that ran and failed", () => {
	const diagnostic = "No bash shell found. Options:\r\n  1. Install Git for Windows\r\n  the Git for Windows installation of git.exe on PATH";
	expect(failureExcerpt(diagnostic, undefined, "bash")).toEqual({ kind: "missingBash" });
	expect(failureExcerpt(`${diagnostic}\nrg: command not found\nCommand exited with code 127`, 127, "bash"))
		.toEqual({ kind: "line", text: "rg: command not found" });
});
