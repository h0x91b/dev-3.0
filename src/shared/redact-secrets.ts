const SECRET_NAME = "(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_KEY|ACCESS_KEY|CREDENTIAL)";
const VALUE = `"(?:[^"\\\\\\n]|\\\\.)*"|'(?:[^'\\\\\\n]|\\\\.)*'|\\S+`;
const SECRET_PATTERNS: Array<[RegExp, string | ((...match: string[]) => string)]> = [
	// NAME=value, any case, bare or quoted.
	[new RegExp(`\\b([A-Za-z0-9_]*${SECRET_NAME}[A-Za-z0-9_]*)[ \\t]*=[ \\t]*(?:${VALUE})`, "gi"), "$1=[redacted]"],
	// "key": "value" and 'key': 'value' as JSON or a dict dump prints them.
	[new RegExp(`(["'])([A-Za-z0-9_.-]*${SECRET_NAME}[A-Za-z0-9_.-]*)\\1[ \\t]*:[ \\t]*(?:"(?:[^"\\\\\\n]|\\\\.)*"|'(?:[^'\\\\\\n]|\\\\.)*'|[^\\s,}\\]]+)`, "gi"), `$1$2$1: [redacted]`],
	// X-Api-Key: abc — a quoted value whole, a bare one to the end of the line.
	[
		new RegExp(`\\b(X-[A-Za-z0-9-]*(?:Api-?Key|Token|Secret|Password|Auth)[A-Za-z0-9-]*)(["']?)[ \\t]*:[ \\t]*(?:("|')(?:(?!\\3)[^\\\\\\n]|\\\\.)*\\3|[^\\n]*)`, "gi"),
		(_all, name, nameQuote, valueQuote) => `${name}${nameQuote}: ${valueQuote ?? ""}[redacted]${valueQuote ?? ""}`,
	],
	// Authorization: Bearer abc, Digest username="u", response="x": the rest of the line is the credential.
	[
		/\b((?:Proxy-)?Authorization)(["']?)[ \t]*:[ \t]*(["']?)(?:(Bearer|Basic|Digest|Token)[ \t]+)?[^\n]*/gi,
		(all, name, nameQuote, valueQuote, scheme) =>
			`${name}${nameQuote}: ${valueQuote}${scheme ? `${scheme} ` : ""}[redacted]${valueQuote && all.endsWith(valueQuote) ? valueQuote : ""}`,
	],
	// KEY: value only for an UPPER_SNAKE key; lowercase prose like "invalid token: expired" stays.
	[new RegExp(`\\b([A-Z0-9_]*${SECRET_NAME}[A-Z0-9_]*)[ \\t]*:[ \\t]*(?:${VALUE})`, "g"), "$1: [redacted]"],
];

/** Named credentials in a text become `[redacted]`. Give it a bounded text (16 KiB at most), so its cost is bounded too. */
export function redactSecrets(text: string): string {
	return SECRET_PATTERNS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement as string), text);
}
