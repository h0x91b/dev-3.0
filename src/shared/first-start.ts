import type { BorrowedSignIn } from "./harness-accounts";
import type { Project } from "./types";

/** The AI a first job would run on. `dev3`: an account of dev3 Agent. `cli`: an agent found on this computer, signed in. */
export type FirstStartAi = { kind: "dev3"; provider: string; type: "oauth" | "api_key"; accountId: string; borrowed?: BorrowedSignIn } | { kind: "cli"; name: string; codex?: true };

export interface FirstStart {
	/** Nobody has worked here yet: the dashboard shows the three steps instead of itself. */
	needed: boolean;
	/** They closed the three steps and nothing has been added since, so the way back is offered. */
	skipped: boolean;
	ai: FirstStartAi | null;
	/** Codex on this computer has a ChatGPT sign-in dev3 can borrow, and dev3 has no account yet. */
	codexSignIn?: true;
}

/** `repo`: every task gets its own copy. `folder`: the agent works on these very files. */
export type PickedFolder =
	| { ok: true; path: string; name: string; kind: "repo"; branch: string | null }
	| { ok: true; path: string; name: string; kind: "folder"; files: string[]; fileCount: number }
	| { ok: false; reason: "too-wide" | "dev3-data" | "unreadable" };

/** The files of the sample folder, in the order of their texts. */
export const SAMPLE_OFFERS = ["offer-alder.txt", "offer-birch.txt", "offer-cedar.txt"] as const;

/** `taskId`: the coordinator's chat, or the job's own where no coordinator can run. */
export type FirstJobStart = { ok: true; project: Project; taskId: string } | { ok: false; error: string };
