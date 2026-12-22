/**
 * Settings → Extensions → MCP servers (dev3 Agent chats). Adding, importing and approving decide what runs on this
 * computer, so like installing an extension they are desktop only (D12). A remote session may switch a server off,
 * remove it, or test one already approved: no more than a chat turn it can start does.
 * `decisions/2026/12/21/harness-mcp-servers.md`.
 */
import { dev3FallbackAccount } from "../../shared/harness-accounts";
import type { HarnessMcpDiscovery, HarnessMcpImportListing, HarnessMcpOverview, HarnessMcpServerInput, HarnessMcpServerView, HarnessMcpTestResult } from "../../shared/harness-mcp";
import { harnessAccount, listHarnessAccounts } from "../harness/accounts";
import { harnessMcpStore } from "../harness/mcp-store";
import { redactSecrets } from "../harness/mcp-servers";
import { harnessAccountWorker } from "../harness/runner";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { isRemoteRpcCall } from "../rpc-origin";

function desktopOnly(action: string): void {
	if (isRemoteRpcCall()) throw new Error(`${action} is available in the desktop app only`);
}

async function listHarnessMcpServers(): Promise<HarnessMcpOverview> {
	return harnessMcpStore().overview();
}

async function saveHarnessMcpServer(params: { server: HarnessMcpServerInput; previousName?: string }): Promise<HarnessMcpServerView> {
	desktopOnly("Adding MCP servers");
	return harnessMcpStore().save(params.server, params.previousName);
}

/** `hash` is the one the consent dialog showed: a definition that changed since is refused. */
async function approveHarnessMcpServer(params: { name: string; hash: string }): Promise<HarnessMcpServerView> {
	desktopOnly("Turning MCP servers on");
	return harnessMcpStore().approve(params.name, params.hash);
}

async function disableHarnessMcpServer(params: { name: string }): Promise<void> {
	await harnessMcpStore().disable(params.name);
}

async function removeHarnessMcpServer(params: { name: string }): Promise<void> {
	await harnessMcpStore().remove(params.name);
}

/** Read when a list opens, unasked, so it says names only; adding one still goes through Import and its review. */
async function discoverHarnessMcpServers(): Promise<HarnessMcpDiscovery> {
	desktopOnly("Finding MCP servers of other apps");
	return harnessMcpStore().discover();
}

async function listHarnessMcpImports(): Promise<HarnessMcpImportListing> {
	desktopOnly("Importing MCP servers");
	return harnessMcpStore().importCandidates();
}

async function importHarnessMcpServers(params: { keys: string[] }): Promise<HarnessMcpServerView[]> {
	desktopOnly("Importing MCP servers");
	return harnessMcpStore().importServers(params.keys);
}

/** Connects the approved server once, in a dev3 Agent account's worker (where pi lives), and lists its tools. */
async function testHarnessMcpServer(params: { name: string }): Promise<HarnessMcpTestResult> {
	if (!isOwnHarnessEnabled()) throw new Error("Turn on Settings → Advanced Experience → dev3 Agent (beta) first.");
	const { launch, secrets } = await harnessMcpStore().approvedLaunch(params.name);
	const { accounts, defaultId } = listHarnessAccounts();
	const account = dev3FallbackAccount(accounts, defaultId, (entry) => entry.signIns.length > 0) ?? accounts[0];
	if (!account) throw new Error("Add a dev3 Agent account first (Settings → Accounts): the test runs in its worker.");
	try {
		const worker = harnessAccountWorker({ ...(await harnessAccount(account.id)), extensionSet: "" });
		return await worker.probeMcp(launch, secrets);
	} catch (error) {
		return { ok: false, error: redactSecrets(String((error as Error)?.message ?? error), secrets), durationMs: 0 };
	}
}

export const harnessMcpHandlers = {
	listHarnessMcpServers,
	saveHarnessMcpServer,
	approveHarnessMcpServer,
	disableHarnessMcpServer,
	removeHarnessMcpServer,
	discoverHarnessMcpServers,
	listHarnessMcpImports,
	importHarnessMcpServers,
	testHarnessMcpServer,
};
