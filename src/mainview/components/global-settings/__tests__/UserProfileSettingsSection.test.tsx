import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyProfileEdit, emptyUserProfile, type UserProfile, type UserProfileEdit } from "../../../../shared/user-profile";
import { I18nProvider, useT } from "../../../i18n";

const host = vi.hoisted(() => ({ profile: null as unknown, edits: [] as unknown[] }));
vi.mock("../../../rpc", () => ({
	api: {
		request: {
			getUserProfile: vi.fn(async () => host.profile),
			editUserProfile: vi.fn(async ({ edit }: { edit: UserProfileEdit }) => {
				host.edits.push(edit);
				host.profile = applyProfileEdit(host.profile as UserProfile, edit, 1_000, `new-${host.edits.length}`);
				return host.profile;
			}),
		},
	},
}));
vi.mock("../../../confirm", () => ({ confirm: vi.fn(async () => true) }));
vi.mock("../../../toast", () => ({ toast: { error: vi.fn() } }));

import { confirm } from "../../../confirm";
import { toast } from "../../../toast";
import UserProfileSettingsSection from "../UserProfileSettingsSection";

function Page() {
	return <UserProfileSettingsSection t={useT()} />;
}
async function open(topics: UserProfile["topics"] = []) {
	host.profile = { ...emptyUserProfile(), topics };
	render(<I18nProvider><Page /></I18nProvider>);
	await screen.findByText("Topics");
}
const sql = { id: "a", name: "sql", level: "working" as const, setBy: "agent" as const, levelAt: 0, reason: "asked what an index is", taskSeq: 12 };
const edits = () => (host.edits as UserProfileEdit[]).filter((edit) => edit.type !== "markSeen");

beforeEach(() => {
	host.edits.length = 0;
	vi.clearAllMocks();
});

describe("the profile page", () => {
	it("shows who set a level and why, and marks a change until the next visit", async () => {
		await open([{ ...sql, unseen: true }]);
		const row = screen.getByTestId("user-profile-topic");
		expect(row).toHaveTextContent(/New.*Set by an agent in task #12.*asked what an index is/);
		await waitFor(() => expect(host.edits).toEqual([{ type: "markSeen" }]));
		expect(row).toHaveTextContent("New");
	});

	it("switches the topic labels under dev3 Agent answers, on by default", async () => {
		await open([sql]);
		const label = "Show topics and levels under dev3 Agent answers";
		expect(screen.getByRole("switch", { name: label })).toHaveAttribute("aria-checked", "true");
		fireEvent.click(screen.getByRole("switch", { name: label }));
		await waitFor(() => expect(screen.getByRole("switch", { name: label })).toHaveAttribute("aria-checked", "false"));
		fireEvent.click(screen.getByRole("switch", { name: label }));
		await waitFor(() => expect(screen.getByRole("switch", { name: label })).toHaveAttribute("aria-checked", "true"));
		expect(edits()).toEqual([{ type: "answerLabels", shown: false }, { type: "answerLabels", shown: true }]);
	});

	it("changes a level, which makes it the person's own", async () => {
		await open([sql]);
		fireEvent.change(screen.getByLabelText("Level for sql"), { target: { value: "expert" } });
		await screen.findByText(/Set by you/);
		expect(edits()).toEqual([{ type: "setLevel", id: "a", level: "expert" }]);
	});

	it("adds a topic, and explains a duplicate instead of losing the text", async () => {
		await open([sql]);
		const name = screen.getByLabelText("Topic name");
		fireEvent.change(name, { target: { value: "SQL" } });
		fireEvent.click(screen.getByRole("button", { name: "Add topic" }));
		await waitFor(() => expect(toast.error).toHaveBeenCalledWith("This topic is already in the list.", expect.anything()));
		expect(name).toHaveValue("SQL");
		fireEvent.change(name, { target: { value: "git" } });
		fireEvent.click(screen.getByRole("button", { name: "Add topic" }));
		await screen.findByLabelText("Rename git");
		expect(name).toHaveValue("");
	});

	it("merges and deletes only after a confirmation", async () => {
		await open([sql, { ...sql, id: "b", name: "postgres" }]);
		vi.mocked(confirm).mockResolvedValueOnce(false);
		fireEvent.click(screen.getByRole("button", { name: "Delete sql" }));
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
		expect(edits()).toEqual([]);
		fireEvent.click(screen.getByLabelText("Merge postgres into another topic"));
		const option = screen.getByRole("option", { name: "sql" });
		expect(screen.getByText("sql").closest(".streamer-private")).not.toBeNull();
		fireEvent.click(option);
		await waitFor(() => expect(screen.getAllByTestId("user-profile-topic")).toHaveLength(1));
		expect(edits()).toEqual([{ type: "merge", from: "b", into: "a" }]);
	});

	it("answers an agent's suggestion", async () => {
		await open([{ ...sql, setBy: "person", suggestion: { level: "newcomer", reason: "asked what a join is", at: 0 } }]);
		expect(screen.getByText(/suggests Newcomer: asked what a join is/)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Keep Intermediate" }));
		await waitFor(() => expect(screen.queryByText(/suggests/)).toBeNull());
		expect(edits()).toEqual([{ type: "answerSuggestion", id: "a", level: "newcomer", accept: false }]);
	});

	it("saves answer preferences, turns off and erases", async () => {
		await open([sql]);
		fireEvent.change(screen.getByLabelText("Answer length"), { target: { value: "short" } });
		const note = screen.getByLabelText("Note for agents");
		fireEvent.change(note, { target: { value: "risk first" } });
		fireEvent.blur(note);
		await waitFor(() => expect((host.profile as UserProfile).preferences).toEqual({ length: "short", tables: false, note: "risk first" }));
		fireEvent.click(screen.getByRole("switch", { name: "Agents use my profile" }));
		await waitFor(() => expect((host.profile as UserProfile).enabled).toBe(false));
		expect(screen.getByLabelText("Rename sql")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Erase profile" }));
		await screen.findByText(/Nothing here yet/);
		expect((host.profile as UserProfile).enabled).toBe(false);
	});

	it("follows a change made while it is open", async () => {
		await open();
		act(() => { window.dispatchEvent(new CustomEvent("rpc:userProfileUpdated", { detail: { profile: { ...emptyUserProfile(), topics: [sql] } } })); });
		expect(within(screen.getByTestId("user-profile-topic")).getByLabelText("Rename sql")).toBeInTheDocument();
	});

	it("puts everything personal behind streamer mode, but not the examples in empty fields", async () => {
		await open([sql]);
		expect(screen.getByLabelText("Note for agents")).not.toHaveClass("streamer-private");
		fireEvent.change(screen.getByLabelText("Note for agents"), { target: { value: "mine" } });
		for (const node of [screen.getByLabelText("Rename sql"), screen.getByText(/asked what an index is/), screen.getByLabelText("Note for agents")]) {
			expect(node).toHaveClass("streamer-private");
		}
		fireEvent.click(screen.getByRole("button", { name: "Delete sql" }));
		await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ personal: true })));
	});
});
