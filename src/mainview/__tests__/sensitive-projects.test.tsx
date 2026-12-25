import { describe, expect, it, beforeEach, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import type { Project } from "../../shared/types";
import { setStreamerMode } from "../streamer-mode";
import { MASK_CLASS, setSensitiveProjectIds, useProjectPrivacy, isProjectMaskedForDisplay, releaseSensitiveProjectWaiters, whenSensitiveProjectsKnown } from "../sensitive-projects";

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
	it("locks and masks it once streamer mode goes on", () => {
		render(<Probe project={makeProject({ sensitive: true })} />);
		act(() => setStreamerMode(true));
		expect(screen.getByTestId("probe").textContent).toBe("locked");
		expect(screen.getByTestId("probe").className).toContain(MASK_CLASS);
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
});

describe("whenSensitiveProjectsKnown", () => {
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
});
