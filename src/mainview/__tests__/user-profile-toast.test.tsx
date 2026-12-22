// dev3-test: real-locales
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ALL_LOCALES, I18nProvider, useT } from "../i18n";
import { OPEN_SETTINGS_SECTION_EVENT } from "../state";
import { ToastHost } from "../toast";
import { showUserProfileToast } from "../user-profile-toast";
import type { UserProfileNotice } from "../../shared/user-profile";

const notice: UserProfileNotice = { topic: "databases", level: "expert", reason: "tuned vacuum by hand", first: false, taskId: "t1", taskSeq: 7, taskTitle: "Tune the store", projectId: "p1", projectName: "Demo" };

function Raise(props: Partial<UserProfileNotice>) {
	const t = useT();
	return <button type="button" onClick={() => showUserProfileToast({ ...notice, ...props }, t)}>raise</button>;
}

function raise(props: Partial<UserProfileNotice> = {}) {
	const { container } = render(<I18nProvider><ToastHost /><Raise {...props} /></I18nProvider>);
	act(() => fireEvent.click(screen.getByText("raise")));
	return container.querySelector<HTMLElement>("[data-toast-card]")!;
}

afterEach(() => localStorage.removeItem("dev3-locale"));

it.each([false, true])("says who changed what and why, and opens the profile (first: %s)", (first) => {
	const opened = vi.fn();
	window.addEventListener(OPEN_SETTINGS_SECTION_EVENT, opened);
	const card = raise({ first });
	expect(card).toHaveTextContent("An agent estimated how well you know this topic");
	expect(card).toHaveTextContent("Why: tuned vacuum by hand");
	expect(card).toHaveTextContent("Agent in task #7 · Demo · Tune the store");
	expect(card.textContent?.includes("model providers")).toBe(first);
	// The explanation must not disappear before it is read.
	expect(!!card.querySelector("[data-toast-progress]")).toBe(!first);
	fireEvent.click(screen.getByRole("button", { name: /^Correct or turn off in your profile: #7 · Demo · Tune the store — .*databases\. Level: Expert\./ }));
	expect((opened.mock.calls[0][0] as CustomEvent).detail).toBe("profile");
	window.removeEventListener(OPEN_SETTINGS_SECTION_EVENT, opened);
});

it("tells a changed level from a new topic without relying on colour", () => {
	const card = raise({ previous: "working" });
	expect(card).toHaveTextContent("An agent changed its estimate of how well you know this topic");
	expect(card).toHaveTextContent("Level: Expert. Before: Intermediate.");
	const steps = [...card.querySelector("[data-profile-scale]")!.children].map((step) => step.textContent);
	expect(steps).toEqual(["Newcomer", "Intermediatebefore", "● Expert"]);
});

it("blurs everything that tells the topic, the level or the reason on camera", () => {
	const card = raise();
	for (const text of ["databases", "In new chats, agents will go straight to the point and skip the basics.", "tuned vacuum by hand"]) {
		const node = [...card.querySelectorAll("div, span")].reverse().find((el) => el.textContent === text && !el.classList.contains("sr-only"));
		expect(node?.closest(".streamer-private"), text).not.toBeNull();
	}
	// A blur leaves the lit step readable, so index.css hides the scale instead.
	const css = readFileSync(resolve(__dirname, "../index.css"), "utf8");
	expect(card.querySelector("[data-profile-scale]")).not.toBeNull();
	expect(css).toMatch(/\[data-streamer="on"\] \[data-profile-scale\] \{\s*visibility: hidden;/);
});

it.each(ALL_LOCALES.flatMap((locale) => (["newcomer", "working", "expert"] as const).map((level) => ({ locale, level }))))("keeps the agent's words as written in $locale, $level", ({ locale, level }) => {
	localStorage.setItem("dev3-locale", locale);
	const card = raise({ level, topic: "Контекст LLM", reason: "Различает autocompact и «кеш»" });
	expect(card).toHaveTextContent("Контекст LLM");
	expect(card).toHaveTextContent("Различает autocompact и «кеш»");
	expect(card.textContent).not.toMatch(/userProfile\.|[{}]/);
});
