import type { ExtensionInspection, ExtensionSource, ExtensionsOverview, InstalledExtension } from "../../shared/extensions";
import type { ExtensionFailuresSnapshot } from "../../shared/extension-failures";
import { forgetExtensionFailures, getExtensionFailures as readExtensionFailures, markExtensionLoaded, recordExtensionFailureReport } from "../extension-failures";
import { forgetExtensionRuns, recordExtensionLoaded, recordExtensionRendered } from "../extension-runs";
import {
	getExtensionsOverview,
	inspectExtension as inspectSource,
	installExtension as installSource,
	readExtensionSource,
	removeExtension,
	setBuiltinBoardViewEnabled,
	setExtensionEnabled,
	setExtensionsKillSwitch,
	trustInstalledExtension,
} from "../extensions";
import { isRemoteRpcCall } from "../rpc-origin";
import { getPushMessage } from "./shared-pure";

/**
 * D12: installing, trusting and enabling third-party code happens on the desktop
 * only. Enforced here, not by hiding buttons, so a remote session cannot do it at all.
 */
function desktopOnly(action: string): void {
	if (isRemoteRpcCall()) throw new Error(`${action} is available in the desktop app only`);
}

async function listExtensions(): Promise<ExtensionsOverview> {
	return getExtensionsOverview();
}

async function inspectExtension(params: ExtensionSource): Promise<ExtensionInspection> {
	desktopOnly("Installing extensions");
	return inspectSource(params);
}

async function installExtension(params: ExtensionSource & { consent: boolean; codeHash: string }): Promise<InstalledExtension> {
	desktopOnly("Installing extensions");
	return installSource(params, params.consent, params.codeHash);
}

async function trustExtension(params: { id: string; codeHash: string }): Promise<InstalledExtension> {
	desktopOnly("Trusting extensions");
	return trustInstalledExtension(params.id, params.codeHash);
}

/** A remote session may switch one off, like the kill switch: a dev3 turn's Disable runs from any window. */
async function setExtensionEnabledHandler(params: { id: string; enabled: boolean }): Promise<void> {
	if (params.enabled) desktopOnly("Changing extensions");
	await setExtensionEnabled(params.id, params.enabled);
}

async function setBuiltinBoardViewEnabledHandler(params: { viewId: string; enabled: boolean }): Promise<void> {
	desktopOnly("Changing board views");
	await setBuiltinBoardViewEnabled(params.viewId, params.enabled);
}

/** The one switch a remote session may move, and only towards off (D12). */
async function setExtensionsEnabled(params: { enabled: boolean }): Promise<void> {
	if (params.enabled) desktopOnly("Turning extensions on");
	await setExtensionsKillSwitch(params.enabled);
}

async function uninstallExtension(params: { id: string }): Promise<void> {
	desktopOnly("Removing extensions");
	await removeExtension(params.id);
	forgetExtensionRuns(params.id);
	if (forgetExtensionFailures(params.id)) pushExtensionFailure(params.id);
}

/** The bundle text for the renderer's loader; the same RPC serves the desktop webview and remote browsers. */
async function getExtensionSource(params: { id: string }): Promise<string> {
	return readExtensionSource(params.id);
}

/** Only the changed record travels: the whole state can be 200 extensions × 20 events with stacks. */
function pushExtensionFailure(extensionId: string): void {
	getPushMessage()?.("extensionFailuresChanged", { extensionId, record: readExtensionFailures()[extensionId] ?? null });
}

/** Per extension: the current failure and a short history, since the app started. Read by Settings; the CLI asks for `extension.status`. */
async function getExtensionFailures(): Promise<ExtensionFailuresSnapshot> {
	return readExtensionFailures();
}

/**
 * Any renderer, a remote browser included, reports what went wrong in the extensions it runs.
 * Not desktop-only: a report changes no trust and runs nothing, and bun validates and bounds it.
 */
async function reportExtensionFailure(params: unknown): Promise<void> {
	const extensionId = recordExtensionFailureReport(params);
	if (extensionId) pushExtensionFailure(extensionId);
}

async function reportExtensionLoaded(params: { id: string; codeHash?: string; waiting?: boolean }): Promise<void> {
	if (typeof params?.id !== "string") return;
	recordExtensionLoaded(params.id, params.codeHash, params.waiting === true);
	// A waiting plugin has not run yet, so an earlier failure is not over.
	if (params.waiting !== true && markExtensionLoaded(params.id)) pushExtensionFailure(params.id);
}

async function reportExtensionRendered(params: { id: string; codeHash?: string; itemId: string }): Promise<void> {
	recordExtensionRendered(params?.id, params?.codeHash, params?.itemId);
}

export const extensionsHandlers = {
	listExtensions,
	inspectExtension,
	installExtension,
	trustExtension,
	setExtensionEnabled: setExtensionEnabledHandler,
	setBuiltinBoardViewEnabled: setBuiltinBoardViewEnabledHandler,
	setExtensionsEnabled,
	uninstallExtension,
	getExtensionSource,
	getExtensionFailures,
	reportExtensionFailure,
	reportExtensionLoaded,
	reportExtensionRendered,
};
