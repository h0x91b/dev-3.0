import { describe, expect, it, beforeEach, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import type { Project } from "../../shared/types";
import { setStreamerMode } from "../streamer-mode";
import {
	MASK_CLASS,
	getSensitiveProjectIds,
	isProjectSensitive,
	setSensitiveProjectIds,
	useProjectPrivacy,
	isProjectMaskedForDisplay,
	releaseSensitiveProjectWaiters,
	whenSensitiveProjectsKnown,
} from "../sensitive-projects";

function makeProject(overrides?: Partial<Project>): Project {
	return { id: "p1", name: "Secret", path: "/tmp/secret", ...overrides } as Project;
}

function Probe({ project }: { project: Project | string }) {
	const privacy = useProjectPrivacy();
	return (
		<span data-testid="probe" className={privacy.maskClass(project)}>
			{privacy.isLocked(project) ? "locked" : "open"}
		</span>
	);
}

beforeEach(() => {
	localStorage.clear();
	delete document.documentElement.dataset.streamer;
	setStreamerMode(false);
	setSensitiveProjectIds([], true);
});

describe("the sensitive flag is inert until streamer mode is on", () => {
	it("does not lock a sensitive project while streamer mode is off", () => {
		render(<Probe project={makeProject({ sensitive: true })} />);
		expect(screen.getByTestId("probe").textContent).toBe("open");
		expect(screen.getByTestId("probe").className).toBe("");
	});

	it("locks and masks it once streamer mode goes on", () => {
		render(<Probe project={makeProject({ sensitive: true })} />);
		act(() => setStreamerMode(true));
		expect(screen.getByTestId("probe").textContent).toBe("locked");
		expect(screen.getByTestId("probe").className).toContain(MASK_CLASS);
	});

	it("leaves a project without the flag alone in streamer mode", () => {
		render(<Probe project={makeProject()} />);
		act(() => setStreamerMode(true));
		expect(screen.getByTestId("probe").textContent).toBe("open");
	});
});

describe("verdict by project id", () => {
	it("resolves an id through the published set", () => {
		render(<Probe project="p1" />);
		act(() => setStreamerMode(true));
		expect(screen.getByTestId("probe").textContent).toBe("open");

		act(() => setSensitiveProjectIds(["p1"], true));
		expect(screen.getByTestId("probe").textContent).toBe("locked");
	});

	it("re-renders when the flag is cleared", () => {
		setSensitiveProjectIds(["p1"], true);
		render(<Probe project="p1" />);
		act(() => setStreamerMode(true));
		expect(screen.getByTestId("probe").textContent).toBe("locked");

		act(() => setSensitiveProjectIds([], true));
		expect(screen.getByTestId("probe").textContent).toBe("open");
	});
});

describe("before the project list has loaded", () => {
	it("masks an id in streamer mode, then follows the published set", async () => {
		vi.resetModules();
		const fresh = await import("../sensitive-projects");
		const streamer = await import("../streamer-mode");
		function FreshProbe({ id }: { id: string }) {
			const privacy = fresh.useProjectPrivacy();
			return <span data-testid="fresh" className={privacy.maskClass(id)}>{privacy.isLocked(id) ? "locked" : "open"}</span>;
		}
		act(() => streamer.setStreamerMode(true));
		render(<FreshProbe id="p1" />);
		expect(screen.getByTestId("fresh").className).toContain(MASK_CLASS);
		// Locking refuses navigation, so it waits for real data instead of failing closed.
		expect(screen.getByTestId("fresh").textContent).toBe("open");

		// The same empty set, now loaded: the flag change alone must re-render.
		act(() => fresh.setSensitiveProjectIds([], true));
		expect(screen.getByTestId("fresh").className).toBe("");
		act(() => streamer.setStreamerMode(false));
	});

	it("leaves an empty id unmasked, the same verdict as isLocked", async () => {
		vi.resetModules();
		const fresh = await import("../sensitive-projects");
		const streamer = await import("../streamer-mode");
		function FreshProbe() {
			return <span data-testid="fresh" className={fresh.useProjectPrivacy().maskClass("")} />;
		}
		act(() => streamer.setStreamerMode(true));
		render(<FreshProbe />);
		expect(screen.getByTestId("fresh").className).toBe("");
		act(() => streamer.setStreamerMode(false));
	});

	it("masks nothing while streamer mode is off", async () => {
		vi.resetModules();
		const fresh = await import("../sensitive-projects");
		function FreshProbe() {
			return <span data-testid="fresh" className={fresh.useProjectPrivacy().maskClass("p1")} />;
		}
		render(<FreshProbe />);
		expect(screen.getByTestId("fresh").className).toBe("");
	});
});

describe("the published set", () => {
	it("keeps the last publication", () => {
		setSensitiveProjectIds(["a", "b"], true);
		expect([...getSensitiveProjectIds()].sort()).toEqual(["a", "b"]);
	});

	it("reads the flag off a project object", () => {
		expect(isProjectSensitive(makeProject({ sensitive: true }))).toBe(true);
		expect(isProjectSensitive(makeProject())).toBe(false);
		expect(isProjectSensitive(null)).toBe(false);
	});
});

describe("whenSensitiveProjectsKnown", () => {
	it("waits in streamer mode until the ids come from a loaded project list", async () => {
		setStreamerMode(true);
		setSensitiveProjectIds([], false);
		const settled = vi.fn();
		void whenSensitiveProjectsKnown().then(settled);
		await Promise.resolve();
		expect(settled).not.toHaveBeenCalled();

		setSensitiveProjectIds(["p1"], true);
		await Promise.resolve();
		expect(settled).toHaveBeenCalled();
	});

	it("does not wait with streamer mode off", async () => {
		setSensitiveProjectIds([], false);
		await expect(whenSensitiveProjectsKnown()).resolves.toBeUndefined();
	});

	it("gives up after the timeout so a list that never loads cannot hold a dialog forever", async () => {
		vi.useFakeTimers();
		try {
			setStreamerMode(true);
			setSensitiveProjectIds([], false);
			const known = whenSensitiveProjectsKnown(1_000);
			vi.advanceTimersByTime(1_000);
			await expect(known).resolves.toBeUndefined();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("isProjectMaskedForDisplay fails closed", () => {
	it("masks every project in streamer mode while the list is not loaded", () => {
		setStreamerMode(true);
		setSensitiveProjectIds([], false);
		expect(isProjectMaskedForDisplay("public")).toBe(true);
		expect(isProjectMaskedForDisplay(undefined)).toBe(true);
	});

	it("keeps masking every project after a failed load releases the wait", async () => {
		setStreamerMode(true);
		setSensitiveProjectIds([], false);
		releaseSensitiveProjectWaiters();
		await expect(whenSensitiveProjectsKnown()).resolves.toBeUndefined();
		expect(isProjectMaskedForDisplay("public")).toBe(true);
	});

	it("masks only the sensitive projects once the list has loaded", () => {
		setStreamerMode(true);
		setSensitiveProjectIds(["secret"], true);
		expect(isProjectMaskedForDisplay("secret")).toBe(true);
		expect(isProjectMaskedForDisplay("public")).toBe(false);
	});

	it("masks nothing with streamer mode off", () => {
		setSensitiveProjectIds([], false);
		expect(isProjectMaskedForDisplay("public")).toBe(false);
	});
});
