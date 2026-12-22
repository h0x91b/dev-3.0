import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { HarnessMcpImportListing, HarnessMcpOverview, HarnessMcpServerView } from "../../../../shared/harness-mcp";
import { api } from "../../../rpc";
import { confirm } from "../../../confirm";
import { isRemote } from "../../../utils/platform";
import HarnessMcpSection from "../HarnessMcpSection";
import { argInputs } from "../HarnessMcpServerModal";

vi.mock("../../../rpc", () => ({
	api: {
		request: {
			listHarnessMcpServers: vi.fn(),
			saveHarnessMcpServer: vi.fn(),
			approveHarnessMcpServer: vi.fn(),
			disableHarnessMcpServer: vi.fn(),
			removeHarnessMcpServer: vi.fn(),
			listHarnessMcpImports: vi.fn(),
			discoverHarnessMcpServers: vi.fn(),
			importHarnessMcpServers: vi.fn(),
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
		source: { kind: "import", app: "claude-code", path: "~/.claude.json" },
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
	vi.mocked(api.request.discoverHarnessMcpServers).mockResolvedValue({ found: [], unreadable: [] });
});

describe("HarnessMcpSection", () => {
	it("names what other apps have as it opens, and only opens the import dialog from there", async () => {
		vi.mocked(api.request.discoverHarnessMcpServers).mockResolvedValue({ found: [{ name: "notes", app: "cursor", transport: "stdio", added: false }, { name: "files", app: "claude-code", transport: "stdio", added: true }], unreadable: ["codex"] });
		vi.mocked(api.request.listHarnessMcpImports).mockResolvedValue({ candidates: [], unreadable: [] });
		render(<HarnessMcpSection t={t} />);
		const found = await screen.findByTestId("harness-mcp-discovered");
		expect(found).toHaveTextContent("notes");
		expect(found).toHaveTextContent("Cursor");
		expect(found).not.toHaveTextContent("files");
		expect(found).toHaveTextContent("Codex");
		expect(api.request.listHarnessMcpImports).not.toHaveBeenCalled();
		fireEvent.click(screen.getByTestId("harness-mcp-discovered-import"));
		expect(await screen.findByTestId("harness-mcp-import-dialog")).toBeInTheDocument();
		expect(api.request.importHarnessMcpServers).not.toHaveBeenCalled();
		expect(api.request.approveHarnessMcpServer).not.toHaveBeenCalled();
		expect(api.request.testHarnessMcpServer).not.toHaveBeenCalled();
	});

	it("never looks into other apps from a browser", async () => {
		vi.mocked(isRemote).mockReturnValue(true);
		render(<HarnessMcpSection t={t} />);
		await screen.findByTestId("harness-mcp-remote");
		expect(api.request.discoverHarnessMcpServers).not.toHaveBeenCalled();
	});

	it("turns a server on only through the consent, which shows its source, exact command and variables masked", async () => {
		render(<HarnessMcpSection t={t} />);
		const row = await screen.findByTestId("harness-mcp-row-files");
		expect(within(row).getByTestId("harness-mcp-state")).toHaveTextContent("harness.mcp.state.off");
		fireEvent.click(within(row).getByRole("switch"));
		expect(api.request.approveHarnessMcpServer).not.toHaveBeenCalled();
		const dialog = await screen.findByTestId("harness-mcp-consent");
		expect(within(dialog).getByTestId("harness-mcp-consent-target")).toHaveTextContent(`npx -y @acme/files ${SECRET_MASK}`);
		expect(dialog).toHaveTextContent("~/.claude.json");
		expect(within(dialog).getByTestId("harness-mcp-consent-env")).toHaveTextContent(`API_KEY = ${SECRET_MASK}`);
		expect(within(dialog).getByTestId("harness-mcp-consent-env")).toHaveTextContent('harness.mcp.consent.envBase:{"names":"PATH, HOME"}');
		expect(document.activeElement).toBe(screen.getByTestId("harness-mcp-consent-cancel"));
		fireEvent.click(screen.getByTestId("harness-mcp-consent-confirm"));
		await waitFor(() => expect(api.request.approveHarnessMcpServer).toHaveBeenCalledWith({ name: "files", hash: "hash-1" }));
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

	it("cannot turn on a server with problems, and says why", async () => {
		vi.mocked(api.request.listHarnessMcpServers).mockResolvedValue(overview([server({ problems: ['Value "!cmd" runs a command.'] })]));
		render(<HarnessMcpSection t={t} />);
		const row = await screen.findByTestId("harness-mcp-row-files");
		expect(within(row).getByRole("switch")).toHaveAttribute("tabindex", "-1");
		expect(row).toHaveTextContent("runs a command");
	});

	it("is read-only in a remote session except for test, off and remove", async () => {
		vi.mocked(isRemote).mockReturnValue(true);
		vi.mocked(api.request.listHarnessMcpServers).mockResolvedValue(overview([server(), server({ name: "web", state: "on" })]));
		render(<HarnessMcpSection t={t} />);
		const offRow = await screen.findByTestId("harness-mcp-row-files");
		expect(within(offRow).getByRole("switch")).toHaveAttribute("tabindex", "-1");
		expect(screen.queryByTestId("harness-mcp-add")).not.toBeInTheDocument();
		expect(screen.queryByTestId("harness-mcp-import")).not.toBeInTheDocument();
		expect(screen.queryByTestId("harness-mcp-edit")).not.toBeInTheDocument();
		expect(screen.getByTestId("harness-mcp-remote")).toBeInTheDocument();
		const onRow = screen.getByTestId("harness-mcp-row-web");
		expect(within(onRow).getByTestId("harness-mcp-test")).toBeInTheDocument();
		fireEvent.click(within(onRow).getByTestId("harness-mcp-remove"));
		await waitFor(() => expect(api.request.removeHarnessMcpServer).toHaveBeenCalledWith({ name: "web" }));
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

	it("imports only the picked servers and never offers an unsupported one", async () => {
		const listing: HarnessMcpImportListing = {
			candidates: [
				{ key: "cursor:docs", app: "cursor", path: "~/.cursor/mcp.json", name: "docs", view: { name: "docs", transport: "http", url: { text: "https://docs.example.com/mcp", masked: false }, problems: [] }, clash: false, suggestedName: "docs" },
				{ key: "cursor:files", app: "cursor", path: "~/.cursor/mcp.json", name: "files", view: { name: "files", transport: "stdio", command: "npx", args: [], problems: [] }, clash: true, suggestedName: "files-2" },
				{ key: "cursor:old", app: "cursor", path: "~/.cursor/mcp.json", name: "old", view: { name: "old", transport: "http", url: { text: "https://old.example.com/sse", masked: false }, problems: [] }, clash: false, suggestedName: "old", unsupported: "SSE servers are not supported." },
			],
			unreadable: [{ path: "~/.codex/config.toml", reason: "not valid TOML" }],
		};
		vi.mocked(api.request.listHarnessMcpImports).mockResolvedValue(listing);
		vi.mocked(api.request.importHarnessMcpServers).mockResolvedValue([server({ name: "docs" }), server({ name: "files-2" })]);
		render(<HarnessMcpSection t={t} />);
		fireEvent.click(await screen.findByTestId("harness-mcp-import"));
		const dialog = await screen.findByTestId("harness-mcp-import-dialog");
		const old = await within(dialog).findByTestId("harness-mcp-import-cursor:old");
		expect(within(old).getByRole("checkbox")).toBeDisabled();
		expect(dialog).toHaveTextContent("files-2");
		expect(dialog).toHaveTextContent("not valid TOML");
		fireEvent.click(within(within(dialog).getByTestId("harness-mcp-import-cursor:docs")).getByRole("checkbox"));
		fireEvent.click(within(within(dialog).getByTestId("harness-mcp-import-cursor:files")).getByRole("checkbox"));
		fireEvent.click(within(dialog).getByTestId("harness-mcp-import-confirm"));
		await waitFor(() => expect(api.request.importHarnessMcpServers).toHaveBeenCalledWith({ keys: ["cursor:docs", "cursor:files"] }));
	});
});

describe("argInputs", () => {
	it("keeps each masked line by index once, and sends everything else as typed", () => {
		const shown = [{ text: "--token", masked: false }, { text: SECRET_MASK, masked: true }, { text: SECRET_MASK, masked: true }];
		expect(argInputs(`--token\n${SECRET_MASK}\n\n${SECRET_MASK}\nnew`, shown)).toEqual(["--token", { keep: 1 }, { keep: 2 }, "new"]);
		expect(argInputs(SECRET_MASK, undefined)).toEqual([SECRET_MASK]);
	});
});
