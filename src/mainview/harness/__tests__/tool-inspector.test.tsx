import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { I18nProvider } from "../../i18n";
import { tabTarget } from "../../task-panels/harness-item-panel";
import { ToolDetail } from "../HarnessBlocks";

const detail = (props: Partial<Parameters<typeof ToolDetail>[0]> & { name: string; args: Record<string, unknown> }) =>
	render(
		<I18nProvider>
			<ToolDetail state="done" projectId="p" taskId="t" fill {...props} />
		</I18nProvider>,
	);

describe("the tool inspector tab (parity slice: inspector)", () => {
	it("names a tab by its target as a person would, never as JSON", () => {
		expect(tabTarget("context_list", { limit: 1 })).toBe("");
		expect(tabTarget("bash", { command: "bun run test:bun -- worktree-cleanup" })).toBe("bun run test:bun");
		expect(tabTarget("read", { path: "src/bun/worktree-cleanup.ts" })).toBe("worktree-cleanup.ts");
		expect(tabTarget("grep", { pattern: "rmSync", path: "src" })).toBe("rmSync  src");
		expect(tabTarget("web_fetch", { url: "https://example.com/a", timeout: 5 })).toBe("https://example.com/a");
		expect(tabTarget("bash", { command: "  bun run test:bun -- x" })).toBe("bun run test:bun");
	});

	it("lists an unknown tool's arguments as keys and values, and frames its output", () => {
		detail({ name: "context_list", args: { limit: 1, kinds: ["tool"] }, result: { text: "25 entries", isError: false } });
		const args = screen.getByTestId("harness-tool-args");
		expect(within(args).getByText("limit").nextElementSibling).toHaveTextContent("1");
		expect(within(args).getByText("kinds").nextElementSibling).toHaveTextContent('["tool"]');
		expect(screen.queryByText(/"limit": 1/)).toBeNull();
		expect(screen.getByRole("heading", { name: "Output" })).toBeTruthy();
		expect(screen.getByTestId("harness-tool-output")).toHaveTextContent("25 entries");
	});

	it("puts what failed on top and colours the runner's failing lines, not the whole output", () => {
		const text = " ✓ removes the worktree on macOS\n × removes the worktree on Windows\n\nCommand exited with code 1";
		detail({ name: "bash", args: { command: "bun test" }, state: "failed", result: { text, isError: true, exitCode: 1 } });
		expect(screen.getByTestId("harness-tool-failure-detail")).toHaveTextContent("× removes the worktree on Windows");
		// The tab's heading carries a one-line command whole: no second copy.
		expect(screen.queryByRole("heading", { name: "Command" })).toBeNull();
		const output = screen.getByTestId("harness-tool-output");
		expect(within(output).getByText(/× removes the worktree on Windows/).className).toContain("text-danger");
		expect(within(output).getByText("✓").className).toContain("text-success");
		expect(within(output).getByText(/removes the worktree on macOS/).className).not.toContain("text-success");
		expect(output.className).not.toContain("text-danger");
	});

	it("paints nothing red in a call that worked, and draws the clip marker muted (review 2730 W1, N2)", () => {
		const text = "class FooError(Exception):\n    ENOENT: kept as text\n… 1200 characters not shown …\nend";
		detail({ name: "read", args: { path: "a.py" }, result: { text, isError: false } });
		const output = screen.getByTestId("harness-tool-output");
		expect(output.querySelector(".text-danger")).toBeNull();
		expect(within(output).getByText(/characters not shown/).className).toContain("italic");
	});

	it("leaves a bare exit code to the heading: no strip that only repeats it (review 2730 N1)", () => {
		detail({ name: "bash", args: { command: "make" }, state: "failed", result: { text: "Command exited with code 2", isError: true, exitCode: 2 } });
		expect(screen.queryByTestId("harness-tool-failure-detail")).toBeNull();
	});

	it("shows a running call's tail as one text node (review 2730 N3)", () => {
		detail({ name: "bash", args: { command: "make" }, state: "running", tail: "step 1\nstep 2" });
		const output = screen.getByTestId("harness-tool-output");
		expect(output.children).toHaveLength(0);
		expect(output.textContent).toBe("step 1\nstep 2");
	});

	it("keeps every frame at full height, so a long command scrolls the tab instead of being cut", () => {
		detail({ name: "bash", args: { command: "cat <<'EOF'\nlong\nEOF" }, result: { text: "ok", isError: false } });
		for (const name of ["Command", "Output"]) {
			expect(screen.getByRole("heading", { name }).closest("section")).toHaveClass("shrink-0");
		}
	});
});
