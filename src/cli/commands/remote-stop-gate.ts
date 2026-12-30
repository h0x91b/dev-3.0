/** What `dev3 remote stop` and `restart` do before they end a server that still runs agents' background commands. */
import { createInterface } from "node:readline";
import { isProcessAlive } from "../../bun/remote-state";
import { commandLines, type NamedCommand } from "../../shared/named-command";
import { sendRequest } from "../socket-client";

const ASK_TIMEOUT_MS = 5_000;
const POLL_MS = 2_000;

interface StopGate {
	/** `signal`: end the server now. `gone`: it waited for the commands and stopped itself. `kept`: the user, or the app, called it off. */
	outcome: "signal" | "gone" | "kept";
}

interface StopGateDeps {
	terminal: boolean;
	ask: (question: string) => Promise<string | null>;
	request: (method: string, params: Record<string, unknown>) => Promise<{ ok: boolean; data?: unknown }>;
	alive: (pid: number) => boolean;
	print: (text: string) => void;
	pollMs: number;
	/** A server that no longer answers but does not exit either is ended by the caller after this long. */
	stuckMs: number;
}

function askLine(question: string): Promise<string | null> {
	return new Promise((resolve) => {
		const reader = createInterface({ input: process.stdin, output: process.stdout });
		let answered = false;
		reader.once("SIGINT", () => reader.close());
		reader.once("close", () => { if (!answered) resolve(null); });
		reader.question(question, (line) => {
			answered = true;
			reader.close();
			resolve(line.trim().toLowerCase());
		});
	});
}

/** A script, a service manager and a server that does not answer are never held up. */
export async function clearToStop(server: { pid: number; socketPath: string }, verb: "stop" | "restart", stuckMs: number, given: Partial<StopGateDeps> = {}): Promise<StopGate["outcome"]> {
	const deps: StopGateDeps = {
		terminal: process.stdin.isTTY === true && process.stdout.isTTY === true,
		ask: askLine,
		request: (method, params) => sendRequest(server.socketPath, method, params, { timeoutMs: ASK_TIMEOUT_MS }),
		alive: isProcessAlive,
		print: (text) => void process.stdout.write(`${text}\n`),
		pollMs: POLL_MS,
		stuckMs,
		...given,
	};
	if (!deps.terminal) return "signal";
	const read = async (method: string) => {
		const answer = await deps.request(method, {}).catch(() => null);
		return answer?.ok ? answer.data as { commands: NamedCommand[]; waiting?: boolean } : null;
	};
	const running = (await read("remote.restartCommands"))?.commands ?? [];
	if (running.length === 0) return "signal";
	const what = running.length === 1 ? "1 background command" : `${running.length} background commands`;
	deps.print(`If the server ${verb}s now, it cuts off ${what} of your agents, and what they have done so far is lost:\n${commandLines(running)}\n`);
	for (;;) {
		const choice = await deps.ask(`[w] wait for them, then ${verb}   [n] ${verb} now   [c] cancel\nYour choice (Enter: wait): `);
		if (choice === null || choice === "c" || choice === "cancel") {
			deps.print("Cancelled. The server keeps running.");
			return "kept";
		}
		if (choice === "n" || choice === "now") return "signal";
		if (choice === "" || choice === "w" || choice === "wait") break;
	}
	// A server that stops at once may be gone before it answers.
	await deps.request("remote.stopWhenDone", { cliPid: process.pid }).catch(() => null);
	deps.print(`Waiting. The agents work on until the commands are done. Leave this open; Ctrl-C calls it off.`);
	let left = running.length;
	let silentMs = 0;
	while (deps.alive(server.pid)) {
		const state = await read("remote.stopWait");
		silentMs = state ? 0 : silentMs + deps.pollMs;
		if (silentMs >= deps.stuckMs) return "signal";
		if (state && !state.waiting) {
			deps.print("The wait was called off in the app. The server keeps running.");
			return "kept";
		}
		if (state && state.commands.length !== left) {
			left = state.commands.length;
			deps.print(left === 0 ? "The commands are done. The agents finish their current step." : `Still running:\n${commandLines(state.commands)}`);
		}
		await new Promise((resolve) => setTimeout(resolve, deps.pollMs));
	}
	return "gone";
}
