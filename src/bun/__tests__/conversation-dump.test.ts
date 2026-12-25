import { describe, expect, it } from "vitest";
import { parseClaudeTranscript } from "../../shared/conversation-parsers";
import { projectConversationForDump, turnUserText } from "../../shared/conversation-dump";

function jsonl(...records: unknown[]): string {
	return `${records.map((r) => JSON.stringify(r)).join("\n")}\n`;
}

const user = (text: string, uuid = "u1") => ({
	type: "user",
	uuid,
	sessionId: "s1",
	cwd: "/w",
	timestamp: "2026-08-17T10:00:00.000Z",
	message: { role: "user", content: [{ type: "text", text }] },
});

describe("projectConversationForDump", () => {
	it("leaves message text alone at any budget but truncates a file snippet carried in meta", () => {
		const long = "П".repeat(5000);
		const dump = projectConversationForDump(parseClaudeTranscript(jsonl(user(long)), "/t.jsonl"), {
			action: 10,
			payload: 10,
		});
		expect(turnUserText(dump.turns[0])).toBe(long);
		expect(dump.turns[0].events[0].text).toBe(long);
		{
		const source = parseClaudeTranscript(
			jsonl(user("hi"), {
				type: "attachment",
				uuid: "s9",
				sessionId: "s1",
				timestamp: "2026-08-17T10:00:04.000Z",
				attachment: { type: "edited_text_file", filename: "/w/a.ts", snippet: "Z".repeat(5000) },
			}),
			"/t.jsonl",
		);
		const dump = projectConversationForDump(source, { action: 2000, payload: 100 });
		expect(String(dump.notices[0].meta?.snippet)).toContain("…[+4900 chars]");
		}
	});
});
