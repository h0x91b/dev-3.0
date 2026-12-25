// dev3-test: real-locales
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { act } from "react";
import { afterEach, expect, it } from "vitest";
import { I18nProvider, useT } from "../i18n";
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

