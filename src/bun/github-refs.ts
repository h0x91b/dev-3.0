// Hover preview for an `owner/repo#N` mention (see src/shared/github-refs.ts).
// One `gh api repos/o/r/issues/N` call covers issues and PRs. It runs as the
// board's GitHub account first; a board without an account pin then tries the
// other github.com accounts gh knows on a 404, which is also how GitHub hides a
// private repo. dev3's first multi-account gh path: read-only, contained here.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { loadProjects, loadVirtualProjects } from "./data";
import { getGitHubCliStatus, runGitHub } from "./github";
import { createLogger } from "./logger";
import { parseGitHubRef, type GitHubRefPreview, type GitHubRefPreviewItem } from "../shared/github-refs";
import type { GitHubAccount, Project } from "../shared/types";

const log = createLogger("github-refs");
const HOST = "github.com";
const TIMEOUT_MS = 10_000;

/** Owner -> the login that last saw one of its repos, asked right after the board's own. */
const ownerAccounts = new Map<string, string>();
/** A mention nobody could see stays that way for a while: re-asking costs one gh call per account. */
const NOT_VISIBLE_TTL_MS = 5 * 60_000;
const notVisible = new Map<string, { at: number; result: GitHubRefPreview }>();

export function _resetGitHubRefCache(): void {
	ownerAccounts.clear();
	notVisible.clear();
}

export function _notVisibleCacheSize(): number {
	return notVisible.size;
}

interface IssuePayload {
	title?: string;
	html_url?: string;
	state?: string;
	state_reason?: string | null;
	draft?: boolean;
	user?: { login?: string } | null;
	labels?: Array<{ name?: string } | string>;
	comments?: number;
	pull_request?: { merged_at?: string | null } | null;
}

export function itemFromPayload(payload: IssuePayload): GitHubRefPreviewItem {
	const pr = payload.pull_request ?? null;
	const closed = payload.state === "closed";
	const state = pr?.merged_at ? "merged" : closed ? "closed" : pr && payload.draft ? "draft" : "open";
	return {
		kind: pr ? "pr" : "issue",
		state,
		notPlanned: closed && payload.state_reason === "not_planned",
		title: payload.title ?? "",
		url: payload.html_url ?? "",
		author: payload.user?.login ?? null,
		labels: (payload.labels ?? []).flatMap((label) => (typeof label === "string" ? label : label.name ?? [])),
		comments: payload.comments ?? 0,
	};
}

async function contextProject(contextProjectId: string | undefined): Promise<Project | null> {
	if (!contextProjectId) return null;
	const [projects, virtual] = await Promise.all([loadProjects(), loadVirtualProjects()]);
	return [...projects, ...virtual].find((p) => p.id === contextProjectId) ?? null;
}

type AccountPlan =
	| { kind: "ask"; own: string; order: GitHubAccount[] }
	| { kind: "no-gh" }
	| { kind: "pinned-unavailable"; login: string };

/**
 * Who to ask, in order: the board's own account first. A pinned board asks only its
 * pin and never another identity; otherwise the login that last saw this owner, then the rest.
 */
async function planAccounts(project: Project | null, owner: string): Promise<AccountPlan> {
	const status = await getGitHubCliStatus();
	const all = status.accounts.filter((a) => a.host.toLowerCase() === HOST);
	const pinned = project?.githubAuthLogin?.trim();
	if (pinned) {
		const pinHost = project?.githubAuthHost?.trim().toLowerCase();
		const pin = all.find((a) => a.login === pinned && (!pinHost || pinHost === HOST));
		return pin ? { kind: "ask", own: pin.login, order: [pin] } : { kind: "pinned-unavailable", login: pinned };
	}
	if (all.length === 0) return { kind: "no-gh" };
	const own = all.find((a) => a.active) ?? all[0];
	const remembered = ownerAccounts.get(owner.toLowerCase());
	const rank = (a: GitHubAccount) => (a.login === own.login ? 0 : a.login === remembered ? 1 : 2);
	return { kind: "ask", own: own.login, order: [...all].sort((a, b) => rank(a) - rank(b)) };
}

/** Only a 404 means "this account cannot see it": GitHub hides a private repo behind it. A 403 is a rate limit or SSO. */
function isNotVisible(stderr: string): boolean {
	return /\(HTTP 404\)/.test(stderr);
}

function firstLine(text: string): string {
	return text.trim().split("\n")[0] || "gh api failed";
}

export async function previewGitHubRef(raw: string, contextProjectId?: string): Promise<GitHubRefPreview | null> {
	const ref = parseGitHubRef(raw);
	if (!ref) return null;
	const project = await contextProject(contextProjectId);
	const plan = await planAccounts(project, ref.owner);
	if (plan.kind === "no-gh") return { status: "no-gh" };
	if (plan.kind === "pinned-unavailable") return { status: "pinned-unavailable", login: plan.login };
	const cacheKey = `${plan.order.map((a) => a.login).join(",")}\0${raw.trim().toLowerCase()}`;
	const now = Date.now();
	for (const [key, entry] of notVisible) if (now - entry.at >= NOT_VISIBLE_TTL_MS) notVisible.delete(key);
	const cached = notVisible.get(cacheKey);
	if (cached) return cached.result;
	const cwd = project?.kind !== "virtual" && project?.path && existsSync(project.path) ? project.path : homedir();
	const tried: string[] = [];
	let lastError: string | null = null;
	for (const account of plan.order) {
		let result: Awaited<ReturnType<typeof runGitHub>>;
		try {
			result = await runGitHub(
				{ githubAuthHost: account.host, githubAuthLogin: account.login },
				cwd,
				["api", "--hostname", HOST, `repos/${ref.owner}/${ref.repo}/issues/${ref.number}`],
				{ timeoutMs: TIMEOUT_MS },
			);
		} catch (error) {
			// An account whose token cannot be read (empty env var, locked keyring) is skipped, not "tried".
			lastError = String(error instanceof Error ? error.message : error);
			continue;
		}
		tried.push(account.login);
		if (result.ok) {
			let item: GitHubRefPreviewItem;
			try {
				item = itemFromPayload(JSON.parse(result.stdout) as IssuePayload);
			} catch {
				return { status: "error", message: "GitHub returned an unreadable answer" };
			}
			ownerAccounts.set(ref.owner.toLowerCase(), account.login);
			return account.login === plan.own ? { status: "ok", item } : { status: "ok", item, via: account.login };
		}
		if (!isNotVisible(result.stderr)) {
			log.warn("GitHub ref preview failed", { stderr: result.stderr.slice(0, 200) });
			return { status: "error", message: firstLine(result.stderr) };
		}
	}
	if (tried.length === 0) return { status: "error", message: firstLine(lastError ?? "") };
	const result: GitHubRefPreview = { status: "not-visible", accounts: tried };
	notVisible.set(cacheKey, { at: Date.now(), result });
	return result;
}
