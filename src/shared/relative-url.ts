/** A Windows drive path (`C:\\x`, `C:/x`): a local file, though `C:` parses as a URL scheme. */
export function isDrivePath(url: string): boolean {
	return /^[A-Za-z]:[\\/]/.test(url);
}

/** True for a URL naming a path in the checkout rather than a location the webview can fetch. */
export function isRelativeUrl(url: string): boolean {
	return Boolean(url) && !url.startsWith("//") && !/^[a-z][a-z0-9+.-]*:/i.test(url);
}
