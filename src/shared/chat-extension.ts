import type { ExtensionInspection } from "./extensions";

/** What the host says of the folder a dev3 Agent's reply names in `<extension path>`. */
export type ChatExtension =
	/** The chat, or the folder, is someone else's code: no install starts from here. */
	| { state: "foreign" }
	| { state: "unusable"; reason: "path" | "missing" }
	| { state: "unusable"; reason: "invalid"; folder: string; problem: string }
	/** `replaces`: the version of the installed copy with other code; null when that copy has no readable manifest. */
	| { state: "offered"; inspection: ExtensionInspection; replaces?: string | null }
	/** The very same code is installed and trusted. */
	| { state: "installed"; inspection: ExtensionInspection; off: boolean };
