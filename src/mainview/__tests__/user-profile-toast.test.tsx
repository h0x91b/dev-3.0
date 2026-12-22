import { fireEvent, render, screen } from "@testing-library/react";
import { act } from "react";
import { expect, it, vi } from "vitest";
import { I18nProvider, useT } from "../i18n";
import { OPEN_SETTINGS_SECTION_EVENT } from "../state";
import { ToastHost } from "../toast";
import { showUserProfileToast } from "../user-profile-toast";
import type { UserProfileNotice } from "../../shared/user-profile";

const notice: UserProfileNotice = { topic: "databases", level: "expert", reason: "tuned vacuum by hand", first: false, taskId: "t1", projectId: "p1" };

function Raise({ first }: { first: boolean }) {
	const t = useT();
	return <button type="button" onClick={() => showUserProfileToast({ ...notice, first }, t)}>raise</button>;
}

it.each([false, true])("says what changed and why, blurs on camera, and opens the profile (first: %s)", (first) => {
	const opened = vi.fn();
	window.addEventListener(OPEN_SETTINGS_SECTION_EVENT, opened);
	const { container } = render(<I18nProvider><ToastHost /><Raise first={first} /></I18nProvider>);
	act(() => fireEvent.click(screen.getByText("raise")));
	const message = screen.getByText(/Profile updated: databases, Expert\. Based on: tuned vacuum by hand/);
	expect(message).toHaveClass("streamer-private");
	expect(message.textContent?.includes("model providers")).toBe(first);
	// The explanation must not disappear before it is read.
	expect(!!container.querySelector("[data-toast-progress]")).toBe(!first);
	fireEvent.click(screen.getByRole("button", { name: /^Open your profile/ }));
	expect((opened.mock.calls[0][0] as CustomEvent).detail).toBe("profile");
	window.removeEventListener(OPEN_SETTINGS_SECTION_EVENT, opened);
});
