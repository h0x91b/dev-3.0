import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "../../i18n";
import AppMenuBar, {} from "../AppMenuBar";
import type { MenuContext } from "../../../shared/application-menu";

const FULL: MenuContext = { hasTask: true, hasProject: true, hasTerminal: true };
const EMPTY: MenuContext = { hasTask: false, hasProject: false, hasTerminal: false };

describe("AppMenuBar", () => {
	const initialInnerWidth = window.innerWidth;
	const initialMatchMedia = window.matchMedia;

	function mockViewport(width: number) {
		Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
		Object.defineProperty(window, "matchMedia", {
			configurable: true,
			value: vi.fn((query: string) => {
				const match = query.match(/max-width:\s*(\d+)/);
				return {
					matches: match ? width <= Number(match[1]) : false,
					media: query,
					addEventListener: vi.fn(),
					removeEventListener: vi.fn(),
					addListener: vi.fn(),
					removeListener: vi.fn(),
					dispatchEvent: vi.fn(),
				};
			}),
		});
	}

	beforeEach(() => mockViewport(1024));
	afterEach(() => {
		Object.defineProperty(window, "innerWidth", { configurable: true, value: initialInnerWidth });
		Object.defineProperty(window, "matchMedia", { configurable: true, value: initialMatchMedia });
	});

	function renderBar(onAction = vi.fn()) {
		render(
			<I18nProvider>
				<AppMenuBar context={FULL} onAction={onAction} />
			</I18nProvider>,
		);
		return onAction;
	}

	it("opens a dropdown on click and dispatches the action", async () => {
		const user = userEvent.setup();
		const onAction = renderBar();
		await user.click(screen.getByRole("menuitem", { name: "File" }));
		const newTask = await screen.findByRole("menuitem", { name: /New Task/ });
		await user.click(newTask);
		expect(onAction).toHaveBeenCalledWith("open-new-task");
	});

	it("does not dispatch when a disabled item is clicked", async () => {
		const user = userEvent.setup();
		const onAction = vi.fn();
		render(
			<I18nProvider>
				<AppMenuBar context={EMPTY} onAction={onAction} />
			</I18nProvider>,
		);
		// Project menu is present but its items are greyed without a project.
		await user.click(screen.getByRole("menuitem", { name: "Project" }));
		const pull = await screen.findByRole("menuitem", { name: /Pull main/ });
		await user.click(pull);
		expect(onAction).not.toHaveBeenCalled();
	});
});
