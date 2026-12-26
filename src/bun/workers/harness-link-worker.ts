/** The thread between dev3's main thread and the process its harness runs in: see `harness/process-relay.ts`. */
import { dirname } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { HarnessRelay } from "../harness/process-relay";
import type { HostToLink, LinkToProcess, ProcessToLink } from "../harness/process-protocol";
import { spawn } from "../spawn";

const { processPath } = workerData as { processPath: string };

const relay = new HarnessRelay({
	tell: (batch) => parentPort?.postMessage(batch),
	close: () => process.exit(0),
	launch: ({ message, exit }) => {
		const child = spawn([process.execPath, processPath], {
			argv0: "dev3-harness",
			// Bun reads a `.env` and a `bunfig.toml` from here.
			cwd: dirname(processPath),
			// `dev3 remote` runs as a compiled binary: this makes it the Bun it was built with.
			env: { BUN_BE_BUN: "1" },
			serialization: "advanced",
			stdin: "ignore",
			stdout: "inherit",
			stderr: "inherit",
			windowsHide: true,
			ipc: (sent: ProcessToLink) => message(sent),
			onExit: (_child: unknown, code: number | null, signal: string | number | null) => exit(signal ? `signal ${signal}` : `exit ${code}`),
		});
		return { pid: child.pid, send: (sent: LinkToProcess) => void child.send(sent), kill: () => child.kill("SIGKILL") };
	},
});

parentPort?.on("message", (message: HostToLink) => relay.down(message));
