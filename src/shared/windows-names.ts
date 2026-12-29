/** What a Windows user sees dev3 called: in Start, on the desktop, among installed apps and as a download. */

/** `dev3`, or `dev3 Canary`: both can be installed side by side. */
export function windowsDisplayName(channel: string): string {
	if (channel === "stable") return "dev3";
	return `dev3 ${channel === "dev" ? "Development" : channel[0].toUpperCase() + channel.slice(1)}`;
}

/**
 * The shortcut dev3 wrote up to v1.70, `dev-3.0 (stable).lnk`. Nothing else ever used this name, so a file called
 * this that opens dev3 is ours to replace.
 */
export function formerWindowsDisplayName(channel: string): string {
	const label = channel === "canary" ? "Canary" : channel === "dev" ? "Development" : channel;
	return `dev-3.0 (${label})`;
}

export function windowsInstallerName(channel: "stable" | "canary"): string {
	return channel === "stable" ? "dev3-setup.exe" : `dev3-${channel}-setup.exe`;
}
