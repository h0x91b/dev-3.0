/**
 * Settings → Agents → dev3 Agent → MCP servers. Adding a server and turning one on decide what runs on this
 * computer, so like installing an extension they are desktop only (D12). A remote session may switch a server off,
 * remove it, or test one already approved: no more than a chat turn it can start does.
 * `decisions/2026/12/21/harness-mcp-servers.md`.
 */
import { dev3FallbackAccount } from "../../shared/harness-accounts";
import type { HarnessMcpOverview, HarnessMcpPick, HarnessMcpServerInput, HarnessMcpServerView, HarnessMcpTestResult } from "../../shared/harness-mcp";
import { harnessAccount, listHarnessAccounts } from "../harness/accounts";
import { harnessMcpStore } from "../harness/mcp-store";
import { redactSecrets } from "../harness/mcp-servers";
import { harnessAccountWorker } from "../harness/runner";
import { isOwnHarnessEnabled } from "../harness-visibility";
import { isRemoteRpcCall } from "../rpc-origin";
import { OWN_AGENT_FULL_NAME, OWN_AGENT_OFF } from "../../shared/own-agent-name";

function desktopOnly(action: string): void {
	if (isRemoteRpcCall()) throw new Error(`${action} is available in the desktop app only`);
}

/** On the desktop also the servers the user's other apps have set up. */
async function listHarnessMcpServers(): Promise<HarnessMcpOverview> {
	return harnessMcpStore().overview({ others: !isRemoteRpcCall() });
}

async function saveHarnessMcpServer(params: { server: HarnessMcpServerInput; previousName?: string }): Promise<HarnessMcpServerView> {
	desktopOnly("Adding MCP servers");
	return harnessMcpStore().save(params.server, params.previousName);
}

/** On in every chat. */
async function approveHarnessMcpServer(params: HarnessMcpPick): Promise<HarnessMcpServerView> {
	desktopOnly("Turning MCP servers on");
	return harnessMcpStore().approve(params);
}

async function disableHarnessMcpServer(params: { name: string }): Promise<void> {
	await harnessMcpStore().disable(params.name);
}

async function removeHarnessMcpServer(params: { name: string }): Promise<void> {
	await harnessMcpStore().remove(params.name);
}

/** Connects the approved server once, in a dev3 Agent account's worker (where pi lives), and lists its tools. */
async function testHarnessMcpServer(params: { name: string }): Promise<HarnessMcpTestResult> {
	if (!isOwnHarnessEnabled()) throw new Error(`${OWN_AGENT_OFF}. Turn it on in Settings → Advanced Experience first.`);
	const { launch, secrets } = await harnessMcpStore().approvedLaunch(params.name);
	const { accounts, defaultId } = listHarnessAccounts();
	const account = dev3FallbackAccount(accounts, defaultId, (entry) => entry.signIns.length > 0) ?? accounts[0];
	if (!account) throw new Error(`Add an account for ${OWN_AGENT_FULL_NAME.en}, first (Settings → Accounts): the test runs in its worker.`);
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
	testHarnessMcpServer,
};
