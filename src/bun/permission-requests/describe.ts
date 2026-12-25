/** A permission request in the words of the card: what is asked, everything it would run, and the agent's reason. */
import type { PermissionAsk } from "../../shared/permission-requests";
import { visibleApprovalText } from "../../shared/visible-text";

export interface PermissionDescription {
	ask: PermissionAsk;
	body: string;
	reason: string | null;
}

type Input = Record<string, unknown>;

const marked = (mark: string, text: string) => text.split("\n").map((line) => `${mark} ${line}`).join("\n");

/** The fields a card shape already shows; every other one is listed below it, so nothing that runs goes unseen. */
const SHAPES = new Map<string, { ask: PermissionAsk; needs: string[]; body: (input: Input) => string }>(Object.entries({
	Bash: { ask: "command" as const, needs: ["command"], body: (input: Input) => String(input.command) },
	Write: { ask: "write" as const, needs: ["file_path", "content"], body: (input: Input) => `${input.file_path}\n\n${marked("+", String(input.content))}` },
	Edit: { ask: "edit" as const, needs: ["file_path", "old_string", "new_string"], body: (input: Input) => `${input.file_path}\n\n${marked("-", String(input.old_string))}\n${marked("+", String(input.new_string))}` },
	apply_patch: { ask: "edit" as const, needs: ["command"], body: (input: Input) => String(input.command) },
	Read: { ask: "read" as const, needs: ["file_path"], body: (input: Input) => String(input.file_path) },
	WebFetch: { ask: "fetch" as const, needs: ["url"], body: (input: Input) => String(input.url) },
}));

const field = (key: string, value: unknown) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`;

export function describePermission(toolName: string, input: Input): PermissionDescription {
	const reason = typeof input.description === "string" && input.description.trim() ? visibleApprovalText(input.description.trim()) : null;
	const found = SHAPES.get(toolName);
	const shape = found?.needs.every((key) => typeof input[key] === "string") ? found : undefined;
	const rest = Object.entries(input).filter(([key]) => key !== "description" && !shape?.needs.includes(key)).map(([key, value]) => field(key, value));
	const body = shape ? [shape.body(input), ...(rest.length ? [rest.join("\n")] : [])].join("\n\n") : [toolName, ...rest].join("\n");
	return { ask: shape?.ask ?? "tool", body: visibleApprovalText(body), reason };
}

/** What a terminal menu must contain to be this request's: the command, path or address it names. */
export function permissionSubject(input: Input): string | null {
	for (const key of ["command", "file_path", "notebook_path", "url"]) {
		const value = input[key];
		if (typeof value === "string" && value.trim()) return value;
	}
	return null;
}
