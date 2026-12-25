import { act, render, screen } from "@testing-library/react";
import type { Context } from "cordis";
import type { Task } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import { getAppRoot } from "../../plugins/root";
import { resetPluginsForTests } from "../../plugins/runtime";
import type { SlotEntry } from "../../plugins/slot-registry";
import { labelTaskMarkers, placeTaskMarkers, type TaskMarkerItem, type TaskMarkerScope } from "../registry";
import type { TFunction } from "../../i18n";
import { TaskMarkers, TaskMarkersProvider } from "../TaskMarkers";
import { installTaskMarkerBuiltins } from "./install-builtins";

function task(overrides: Partial<Task> = {}): Task {
	return { id: "t1", seq: 1, title: "A task", status: "in-progress", ...overrides } as Task;
}

function marker(id: string, overrides: Partial<TaskMarkerItem> = {}): TaskMarkerItem {
	return {
		id,
		when: () => true,
		label: () => id,
		component: () => <span data-testid={`marker-${id}`} />,
		...overrides,
	};
}

function entry(def: TaskMarkerItem): SlotEntry<TaskMarkerItem> {
	return { def, ctx: getAppRoot() };
}

const card = (overrides: Partial<Task> = {}): TaskMarkerScope => ({ task: task(overrides), surface: "card" });

async function settle(): Promise<void> {
	for (let tick = 0; tick < 50; tick++) await act(async () => {});
}

beforeEach(() => resetPluginsForTests());

describe("placeTaskMarkers", () => {
	it("keeps a marker to its surfaces and hides one whose when() throws", () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		const entries = [
			entry(marker("builtin:card-only", { surfaces: ["card"] })),
			entry(marker("builtin:broken", { when: () => { throw new Error("boom"); } })),
		];
		expect(placeTaskMarkers(entries, card()).map((e) => e.def.id)).toEqual(["builtin:card-only"]);
		expect(placeTaskMarkers(entries, { ...card(), surface: "sidebar" })).toEqual([]);
		errors.mockRestore();
	});

	it("drops a marker whose label() throws, keeps the rest, and reports it once", () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		const entries = [
			entry(marker("builtin:ok")),
			entry(marker("builtin:noisy-label", { label: () => { throw new Error("boom"); } })),
		];
		const t = ((key: string) => key) as TFunction;
		for (let i = 0; i < 100; i++) {
			const labelled = labelTaskMarkers(entries, t, card({ id: `t${i}` }));
			expect(labelled.map((m) => [m.entry.def.id, m.label])).toEqual([["builtin:ok", "builtin:ok"]]);
		}
		expect(errors.mock.calls.filter((call) => String(call[0]).includes("builtin:noisy-label"))).toHaveLength(1);
		errors.mockRestore();
	});
});

describe("TaskMarkers", () => {
	it("[dispose] takes a plugin's markers off every card when the plugin unloads, keeping the built-ins", async () => {
		await installTaskMarkerBuiltins();
		const fiber = getAppRoot().plugin({
			name: "leaving-marker",
			inject: ["taskMarkers"],
			apply(ctx: Context) {
				ctx.taskMarkers.register(marker("builtin:leaving"));
			},
		});
		await settle();
		render(
			<I18nProvider>
				<TaskMarkersProvider>
					{["t1", "t2", "t3"].map((id) => <TaskMarkers key={id} task={task({ id, terminalBackend: "native" })} surface="card" />)}
				</TaskMarkersProvider>
			</I18nProvider>,
		);
		expect(screen.getAllByTestId("marker-builtin:leaving")).toHaveLength(3);
		await act(async () => {
			await fiber.dispose();
		});
		expect(screen.queryAllByTestId("marker-builtin:leaving")).toHaveLength(0);
		expect(screen.getAllByTestId("task-card-native-backend")).toHaveLength(3);
	});
});
