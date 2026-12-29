/** What the app log keeps of a started, silent, killed or crashed account worker: enough to explain it later, nothing private. */
import { createHash } from "node:crypto";
import { availableParallelism, cpus, freemem, loadavg, totalmem } from "node:os";
import { createLogger } from "../logger";
import { logStall } from "../loop-monitor";
import type { HarnessWorkerNote, HarnessWorkerStall } from "./account-worker";
import type { HarnessSessionCost } from "./protocol";
import { OWN_AGENT_NAME } from "../../shared/own-agent-name";

const log = createLogger("harness-worker");

/** Tells accounts apart in one log without naming them. */
export const anonymousAccount = (accountId: string): string => createHash("sha256").update(accountId).digest("hex").slice(0, 8);

function cpuTimes(): { busy: number; all: number } {
	let busy = 0;
	let all = 0;
	for (const { times } of cpus()) {
		const total = times.user + times.nice + times.sys + times.idle + times.irq;
		busy += total - times.idle;
		all += total;
	}
	return { busy, all };
}

/** `cpuBusyPercent` covers the silence so far: Windows has no load average (`loadavg` is all zeros there). */
export function machineLoad(since: { busy: number; all: number } | undefined, now = cpuTimes()): Record<string, number> {
	const [one, five] = loadavg();
	const spent = since ? now.all - since.all : 0;
	return {
		...(process.platform === "win32" ? {} : { load1m: Math.round(one * 10) / 10, load5m: Math.round(five * 10) / 10 }),
		...(since && spent > 0 ? { cpuBusyPercent: Math.round((100 * (now.busy - since.busy)) / spent) } : {}),
		cores: availableParallelism(),
		memoryFreePercent: Math.round((100 * freemem()) / totalmem()),
	};
}

const SAYS: Record<HarnessWorkerNote["kind"], string> = {
	silent: `A ${OWN_AGENT_NAME} worker is not responding`,
	answers: `A ${OWN_AGENT_NAME} worker responds again`,
	killed: `Ended a ${OWN_AGENT_NAME} worker that stopped responding`,
	crashed: `A ${OWN_AGENT_NAME} worker crashed`,
	"chat-stopped": `Stopped a chat of a ${OWN_AGENT_NAME} worker that is not responding`,
	"commands-ended": `Ended the commands of stopped ${OWN_AGENT_NAME} chats`,
};

/** `workers`: how many live now, this one included. More than one shows that chats run in a pool. */
export const logWorkerStarted = (accountId: string, workers: number, maximum: number): void =>
	log.info(`Started a ${OWN_AGENT_NAME} worker`, { account: anonymousAccount(accountId), workers, maximum });

export const logSessionOpened = ({ taskId, runId }: { taskId: string; runId: string }, { bytes, ...cost }: HarnessSessionCost): void =>
	log.info(`Opened a ${OWN_AGENT_NAME} session`, { taskId: taskId.slice(0, 8), runId: runId.slice(0, 8), sessionMb: Math.round(bytes / 100_000) / 10, ...cost });

/** Beside the app's own stall lines, under this tag: which chats waited, and for what. */
export const logWorkerStall = ({ accountId, report, from, to, loadingCode, chats }: HarnessWorkerStall): void =>
	logStall(log, { ...report, account: anonymousAccount(accountId), ...(loadingCode ? { loadingCode } : {}), load: Math.round(loadavg()[0] ?? 0), chats: chats.map((chat) => ({ ...chat, taskId: chat.taskId.slice(0, 8), runId: chat.runId.slice(0, 8) })) }, from, to);

/** One worker's log; made with the worker, so each silence is measured from its own start. */
export function workerHealthLog(): (note: HarnessWorkerNote) => void {
	let since: ReturnType<typeof cpuTimes> | undefined;
	return ({ kind, accountId, silentMs, loadingCode, chats, commands }) => {
		const facts = {
			account: anonymousAccount(accountId),
			silentMs,
			...(loadingCode ? { loadingCode } : {}),
			liveChats: chats.length,
			chats: chats.map((chat) => ({ ...chat, taskId: chat.taskId.slice(0, 8), runId: chat.runId.slice(0, 8) })),
			...(commands === undefined ? {} : { commands }),
			...machineLoad(since),
		};
		if (kind === "silent") since = cpuTimes();
		else if (kind === "answers") since = undefined;
		if (kind === "killed" || kind === "crashed") log.error(SAYS[kind], facts);
		else if (kind === "answers" || kind === "commands-ended") log.info(SAYS[kind], facts);
		else log.warn(SAYS[kind], facts);
	};
}
