import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { Context } from "cordis";
import { I18nProvider } from "../../i18n";
import { getAppRoot } from "../../plugins/root";
import TaskDock from "../TaskDock";
import TaskPanelInstances from "../TaskPanelInstances";
import { openTaskPanel } from "../dock-store";
import type { TaskPanelProps } from "../registry";
import { installTaskPanelBuiltins } from "./install-builtins";

const css = readFileSync(resolve(import.meta.dirname, "../../harness/conversation.css"), "utf8");

/** Top-level and nested rule blocks as [prelude, body] pairs, comments dropped. */
function rules(source: string): Array<[string, string]> {
	const out: Array<[string, string]> = [];
	const stack: string[] = [];
	let buffer = "";
	for (const char of source.replace(/\/\*[\s\S]*?\*\//g, "")) {
		if (char === "{") {
			stack.push(buffer.trim());
			buffer = "";
		} else if (char === "}") {
			const prelude = stack.pop() ?? "";
			if (!prelude.startsWith("@")) out.push([[...stack, prelude].join(" >> "), buffer.trim()]);
			buffer = "";
		} else buffer += char;
	}
	return out;
}

const dockRules = rules(css).filter(([prelude]) => /harness-(dock|session-card)/.test(prelude));
const bodyOf = (match: (prelude: string) => boolean) => dockRules.filter(([prelude]) => match(prelude)).map(([, body]) => body).join("\n");

function Probe({ taskId }: TaskPanelProps) {
	return <div data-testid={`probe-${taskId}`} />;
}

function Screen({ dev3, paneWidth, chatTab }: { dev3?: boolean; paneWidth?: number; chatTab?: boolean }) {
	return (
		<I18nProvider>
			<TaskPanelInstances tasks={[]} />
			<div data-task-workspace="t1" className="relative flex">
				<TaskDock taskId="t1" covered={false} canDock dev3={dev3} paneWidth={paneWidth} chatTab={chatTab} />
			</div>
		</I18nProvider>
	);
}

beforeEach(async () => {
	localStorage.clear();
	await installTaskPanelBuiltins();
	getAppRoot().plugin({
		name: "test-dock-glass",
		inject: ["taskPanels"],
		apply(ctx: Context) {
			ctx.taskPanels.register({ id: "ext:glass", order: 1, title: () => "Glass", component: Probe });
		},
	});
	for (let tick = 0; tick < 50 && !getAppRoot().taskPanels.get("ext:glass"); tick++) await Promise.resolve();
	act(() => openTaskPanel("t1", "ext:glass"));
});

describe("Inspector dock glass hooks", () => {
	it("marks the docked dev3 Inspector and its tab strip, not a terminal task's dock", () => {
		const { unmount } = render(<Screen dev3 paneWidth={1600} />);
		const dock = screen.getByTestId("task-dock");
		expect(dock.classList.contains("harness-dock")).toBe(true);
		expect(screen.getByRole("tablist").parentElement?.classList.contains("harness-dock-bar")).toBe(true);
		unmount();

		render(<Screen paneWidth={1600} />);
		expect(screen.getByTestId("task-dock").classList.contains("harness-dock")).toBe(false);
	});

	it("marks the drawer that opens over a narrow dev3 chat", () => {
		render(<Screen dev3 paneWidth={1000} />);
		fireEvent.click(screen.getByTestId("task-dock-show"));
		const drawer = screen.getByTestId("task-dock");
		expect(drawer.hasAttribute("data-drawer")).toBe(true);
		expect(drawer.classList.contains("harness-dock")).toBe(true);
	});
});

describe("Inspector dock glass styles", () => {
	it("scopes every dock and Session rule to the dark theme", () => {
		expect(dockRules.length).toBeGreaterThan(0);
		for (const [prelude] of dockRules) expect(prelude).toMatch(/\[data-theme="dark"\]/);
	});

	it("lets the shared app gradient through the docked Inspector instead of an opaque fill", () => {
		const docked = bodyOf((p) => p === '[data-theme="dark"] .harness-dock');
		expect(docked).toMatch(/background-color:\s*rgb\(var\(--glass-header-rgb\) \/ 0\.\d+\)/);
		expect(docked).not.toMatch(/backdrop-filter/);
		expect(bodyOf((p) => p.endsWith(".harness-dock .harness-dock-bar"))).toMatch(/background-color:\s*transparent/);
		expect(bodyOf((p) => p.endsWith(".harness-session-card"))).toMatch(/--glass-card-alpha/);
	});

	it("lists -webkit-backdrop-filter before backdrop-filter, or the minifier drops the unprefixed one Chromium needs", () => {
		for (const [, body] of dockRules) {
			if (!body.includes("backdrop-filter")) continue;
			expect(body).toMatch(/-webkit-backdrop-filter:[^;]+;\s*backdrop-filter:/);
		}
	});

	it("keeps the drawer over the transcript dense enough to read without its blur", () => {
		const drawer = bodyOf((p) => p.startsWith("@supports ((") && p.endsWith(".harness-dock[data-drawer]"));
		const alpha = Number(/background-color:\s*rgb\(var\(--glass-column-rgb\) \/ ([\d.]+)\)/.exec(drawer)?.[1]);
		expect(alpha).toBeGreaterThanOrEqual(0.9);
	});

	it("frosts the drawer only where backdrop-filter exists, and keeps it solid elsewhere", () => {
		expect(css).toMatch(/@supports \(\(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\)\) \{\s*\[data-theme="dark"\] \.harness-dock\[data-drawer\] \{[^}]*backdrop-filter: blur/);
		expect(css).toMatch(/@supports not \(\(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\)\) \{\s*\[data-theme="dark"\] \.harness-dock\[data-drawer\] \{\s*background-color: rgb\(var\(--surface-raised\)\);/);
	});

	it("returns the dock, its strip and Session cards to solid surfaces with reduced transparency", () => {
		const reduce = css.slice(css.indexOf("@media (prefers-reduced-transparency: reduce)"));
		const block = reduce.slice(0, reduce.indexOf("\n}\n"));
		expect(block).toMatch(/:is\(\.harness-dock, \.harness-dock\[data-drawer\], \.harness-dock \.harness-dock-bar\) \{\s*background-color: rgb\(var\(--surface-raised\)\);\s*-webkit-backdrop-filter: none;\s*backdrop-filter: none;/);
		expect(block).toMatch(/\.harness-dock \.harness-dock-bar \{\s*border-color: rgb\(var\(--border-default\)\);/);
		expect(block).toMatch(/\.harness-session-card \{\s*background-color: rgb\(var\(--surface-base\) \/ 0\.5\);/);
	});
});
