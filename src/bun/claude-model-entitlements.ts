/**
 * The Claude models a login's organization switched off, from Claude Code's undocumented
 * `modelAccessCache` in `.claude.json` (`[{ apiName, entitled }]` on 2.1.355). Any other shape
 * reads as null, "unknown". Only those two fields are used; nothing from the file is logged.
 * Why: decisions/2026/12/22/claude-model-entitlements-from-claude-json.md.
 */

import { readFile } from "fs/promises";
import { createLogger } from "./logger";

const log = createLogger("claude-model-entitlements");

/** A preset model without its context suffix: `claude-opus-5-6[1m]` → `claude-opus-5-6`. */
export function claudeModelBaseId(model: string): string {
	return model.replace(/\[[^\]]*\]$/, "");
}

/** The model ids the cache marks not entitled, or null when the cache is absent or
 *  has a shape this reader does not know. A model listed as entitled in any entry
 *  is never returned. */
export function parseClaudeModelEntitlements(claudeJson: unknown): Set<string> | null {
	if (!claudeJson || typeof claudeJson !== "object" || Array.isArray(claudeJson)) return null;
	const cache = (claudeJson as Record<string, unknown>).modelAccessCache;
	if (!Array.isArray(cache)) return null;
	const denied = new Set<string>();
	const allowed = new Set<string>();
	for (const entry of cache) {
		if (!entry || typeof entry !== "object") return null;
		const { apiName, entitled } = entry as Record<string, unknown>;
		if (typeof apiName !== "string" || typeof entitled !== "boolean") return null;
		(entitled ? allowed : denied).add(apiName);
	}
	for (const name of allowed) denied.delete(name);
	return denied;
}

/** `parseClaudeModelEntitlements` of the file at `claudeJsonPath`; null when it cannot be read or parsed. */
export async function readClaudeModelEntitlements(claudeJsonPath: string): Promise<Set<string> | null> {
	let raw: string;
	try {
		raw = await readFile(claudeJsonPath, "utf-8");
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		if (code !== "ENOENT") log.warn("Claude model access: .claude.json unreadable", { path: claudeJsonPath, code });
		return null;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		log.warn("Claude model access: .claude.json is not valid JSON", { path: claudeJsonPath });
		return null;
	}
	const denied = parseClaudeModelEntitlements(parsed);
	if (!denied && parsed && typeof parsed === "object" && "modelAccessCache" in parsed) {
		log.warn("Claude model access: unknown modelAccessCache shape", { path: claudeJsonPath });
	}
	return denied;
}
