import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { HarnessMcpOverview, HarnessMcpServerView } from "../../../../shared/harness-mcp";
import { api } from "../../../rpc";
import { confirm } from "../../../confirm";
import { isRemote } from "../../../utils/platform";
import HarnessMcpSection from "../HarnessMcpSection";

vi.mock("../../../rpc", () => ({
	api: {
		request: {
			listHarnessMcpServers: vi.fn(),
			saveHarnessMcpServer: vi.fn(),
			approveHarnessMcpServer: vi.fn(),
			disableHarnessMcpServer: vi.fn(),
			removeHarnessMcpServer: vi.fn(),
			testHarnessMcpServer: vi.fn(),
		},
	},
}));
vi.mock("../../../confirm", () => ({ confirm: vi.fn(async () => true) }));
vi.mock("../../../utils/platform", () => ({ isRemote: vi.fn(() => false) }));
vi.mock("../../../i18n", () => ({
	useT: () => Object.assign((key: string, vars?: Record<string, unknown>) => (vars ? `${key}:${JSON.stringify(vars)}` : key), { plural: (key: string, count: number) => `${key}:${count}` }),
}));

const t = Object.assign((key: string, vars?: Record<string, unknown>) => (vars ? `${key}:${JSON.stringify(vars)}` : key), { plural: (key: string, count: number) => `${key}:${count}` }) as never;

const SECRET_MASK = "•••• 9f3a";

function server(patch: Partial<HarnessMcpServerView> = {}): HarnessMcpServerView {
	return {
		name: "files",
		transport: "stdio",
		command: "npx",
		args: [{ text: "-y", masked: false }, { text: "@acme/files", masked: false }, { text: SECRET_MASK, masked: true }],
		env: [{ name: "API_KEY", refs: [], shown: SECRET_MASK, masked: true }, { name: "TOKEN", refs: ["GH_TOKEN"], shown: "${GH_TOKEN}", masked: false }],
		hash: "hash-1",
		state: "off",
		apps: ["claude-code"],
		source: { kind: "import", app: "claude-code", path: "~/.claude.json" },
		sourcePath: "~/.claude.json",
		problems: [],
		...patch,
	};
}

function overview(servers: HarnessMcpServerView[]): HarnessMcpOverview {
	return { servers, baseEnv: ["PATH", "HOME"] };
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(isRemote).mockReturnValue(false);
	vi.mocked(confirm).mockResolvedValue(true);
	vi.mocked(api.request.listHarnessMcpServers).mockResolvedValue(overview([server()]));
	vi.mocked(api.request.approveHarnessMcpServer).mockResolvedValue(server({ state: "on" }));
	vi.mocked(api.request.testHarnessMcpServer).mockResolvedValue({ ok: true, tools: [], durationMs: 1 });
});

describe("HarnessMcpSection", () => {
	it("turns on a server of the user's own only through the consent, which shows its source, exact command and variables masked", async () => {
		render(<HarnessMcpSection t={t} />);
		const row = await screen.findByTestId("harness-mcp-row-files");
		fireEvent.click(within(row).getByRole("switch"));
		expect(api.request.approveHarnessMcpServer).not.toHaveBeenCalled();
		const dialog = await screen.findByTestId("harness-mcp-consent");
		expect(within(dialog).getByTestId("harness-mcp-consent-target")).toHaveTextContent(`npx -y @acme/files ${SECRET_MASK}`);
		expect(dialog).toHaveTextContent("~/.claude.json");
		expect(within(dialog).getByTestId("harness-mcp-consent-env")).toHaveTextContent(`API_KEY = ${SECRET_MASK}`);
		expect(within(dialog).getByTestId("harness-mcp-consent-env")).toHaveTextContent('harness.mcp.consent.envBase:{"names":"PATH, HOME"}');
		expect(document.activeElement).toBe(screen.getByTestId("harness-mcp-consent-cancel"));
		fireEvent.click(screen.getByTestId("harness-mcp-consent-confirm"));
		await waitFor(() => expect(api.request.approveHarnessMcpServer).toHaveBeenCalledWith({ name: "files", hash: "hash-1", reviewed: true }));
	});

	it("turns on a server another app has set up with the one click, then says it is not running", async () => {
		const found = server({ found: "claude-code:files", trusted: true, source: { kind: "import", app: "claude-code", path: "~/.claude.json", name: "files" } });
		vi.mocked(api.request.listHarnessMcpServers).mockResolvedValueOnce(overview([found])).mockResolvedValue(overview([{ ...found, found: undefined, state: "on" }]));
		vi.mocked(api.request.testHarnessMcpServer).mockResolvedValue({ ok: false, offline: true, error: "refused", durationMs: 4 });
		render(<HarnessMcpSection t={t} />);
		const row = await screen.findByTestId("harness-mcp-row-files");
		expect(api.request.testHarnessMcpServer).not.toHaveBeenCalled();
		fireEvent.click(within(row).getByRole("switch"));
		expect(await screen.findByTestId("harness-mcp-test-result")).toHaveTextContent("contextPanel.mcp.offline");
		expect(api.request.approveHarnessMcpServer).toHaveBeenCalledWith({ name: "files", hash: "hash-1", found: "claude-code:files" });
		expect(screen.queryByTestId("harness-mcp-consent")).not.toBeInTheDocument();
	});

	it("switches an approved server off without a dialog, and tests it on request", async () => {
		vi.mocked(api.request.listHarnessMcpServers).mockResolvedValue(overview([server({ state: "on" })]));
		vi.mocked(api.request.testHarnessMcpServer).mockResolvedValue({ ok: false, error: "The server refused the credentials (HTTP 401).", durationMs: 40 });
		render(<HarnessMcpSection t={t} />);
		fireEvent.click(await screen.findByTestId("harness-mcp-test"));
		expect(await screen.findByTestId("harness-mcp-test-result")).toHaveTextContent("HTTP 401");
		fireEvent.click(screen.getByRole("switch"));
		await waitFor(() => expect(api.request.disableHarnessMcpServer).toHaveBeenCalledWith({ name: "files" }));
		expect(screen.queryByTestId("harness-mcp-consent")).not.toBeInTheDocument();
	});

	it("marks a changed definition and asks for a review instead of loading it", async () => {
		vi.mocked(api.request.listHarnessMcpServers).mockResolvedValue(overview([server({ state: "changed" })]));
		render(<HarnessMcpSection t={t} />);
		const row = await screen.findByTestId("harness-mcp-row-files");
		expect(within(row).getByText("harness.mcp.changedDetail")).toBeInTheDocument();
		expect(within(row).queryByTestId("harness-mcp-test")).not.toBeInTheDocument();
		fireEvent.click(within(row).getByTestId("harness-mcp-review"));
		expect(await screen.findByTestId("harness-mcp-consent")).toBeInTheDocument();
	});

	it("is read-only in a remote session except for test, off and remove", async () => {
		vi.mocked(isRemote).mockReturnValue(true);
		vi.mocked(api.request.listHarnessMcpServers).mockResolvedValue(overview([server(), server({ name: "web", state: "on" })]));
		render(<HarnessMcpSection t={t} />);
		const offRow = await screen.findByTestId("harness-mcp-row-files");
		expect(within(offRow).getByRole("switch")).toHaveAttribute("tabindex", "-1");
		expect(screen.queryByTestId("harness-mcp-add")).not.toBeInTheDocument();
		expect(screen.queryByTestId("harness-mcp-edit")).not.toBeInTheDocument();
		expect(screen.getByTestId("harness-mcp-remote")).toBeInTheDocument();
		const onRow = screen.getByTestId("harness-mcp-row-web");
		expect(within(onRow).getByTestId("harness-mcp-test")).toBeInTheDocument();
		fireEvent.click(within(onRow).getByTestId("harness-mcp-remove"));
		await waitFor(() => expect(api.request.removeHarnessMcpServer).toHaveBeenCalledWith({ name: "web" }));
	});

	it("masks a settings file under home for streamers, where a custom APPDATA can name private folders", async () => {
		const path = "~\\Contoso\\PrivateProject\\Roaming\\Claude\\claude_desktop_config.json";
		vi.mocked(api.request.listHarnessMcpServers).mockResolvedValue({ ...overview([]), files: [{ app: "claude-desktop", path }] });
		render(<HarnessMcpSection t={t} />);
		expect(await screen.findByText(path)).toHaveClass("streamer-private");
	});

	it("edits a server without ever sending a masked value back as a value", async () => {
		vi.mocked(api.request.saveHarnessMcpServer).mockResolvedValue(server({ state: "changed" }));
		render(<HarnessMcpSection t={t} />);
		fireEvent.click(await screen.findByTestId("harness-mcp-edit"));
		fireEvent.click(await screen.findByTestId("harness-mcp-form-save"));
		await waitFor(() => expect(api.request.saveHarnessMcpServer).toHaveBeenCalled());
		const { server: sent, previousName } = vi.mocked(api.request.saveHarnessMcpServer).mock.calls[0][0];
		expect(previousName).toBe("files");
		expect(JSON.stringify(sent)).not.toContain(SECRET_MASK);
		expect(sent).toMatchObject({ transport: "stdio", args: ["-y", "@acme/files", { keep: 2 }], env: [{ name: "API_KEY", keep: true }, { name: "TOKEN", value: "${GH_TOKEN}" }] });
	});

	it("shows the host's refusal inside the form and keeps it open", async () => {
		vi.mocked(api.request.listHarnessMcpServers).mockResolvedValue(overview([]));
		vi.mocked(api.request.saveHarnessMcpServer).mockRejectedValue(new Error("Command: one program, not a shell line."));
		render(<HarnessMcpSection t={t} />);
		expect(await screen.findByTestId("harness-mcp-empty")).toHaveTextContent("harness.mcp.empty");
		fireEvent.click(screen.getByTestId("harness-mcp-add"));
		const form = await screen.findByTestId("harness-mcp-form");
		fireEvent.change(within(form).getByLabelText("harness.mcp.form.name"), { target: { value: "x" } });
		fireEvent.change(within(form).getByLabelText("harness.mcp.form.command"), { target: { value: "npx foo | sh" } });
		fireEvent.click(within(form).getByTestId("harness-mcp-form-save"));
		expect(await screen.findByTestId("harness-mcp-form-error")).toHaveTextContent("not a shell line");
		expect(screen.getByTestId("harness-mcp-form")).toBeInTheDocument();
	});
});

