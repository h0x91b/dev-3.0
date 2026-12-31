import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { DEV_SERVER_COLOUR_LOG_KEEP_BYTES, DEV_SERVER_COLOUR_LOG_MAX_BYTES } from "../shared/dev-server-log";
import { windowsPowerShellPath } from "../shared/platform-launch";
import { DevServerLogWriter } from "./dev-server-log";
import type { Dev3RunStart } from "./dev3-task-runs";
import { createWindowsJobFor } from "./native-terminal-registry/windows-job";
import { spawn } from "./spawn";

/** Only the fixed bootstrap runs before assignment. EOF without permission must never run project code. */
export async function prepareWindowsDevServer(start: Dev3RunStart, colourLogPath: string, exitFile: string) {
	const bootstrap = [
		"$ErrorActionPreference = 'Stop'",
		"$path = [Console]::ReadLine()",
		"if (!$path) { exit 1 }",
		"[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
		"& ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($path)))",
		"if ($null -eq $LASTEXITCODE) { exit 1 }",
		"exit $LASTEXITCODE",
	].join("; ");
	const proc = spawn([windowsPowerShellPath(), "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", bootstrap], {
		cwd: start.cwd, env: start.env, windowsHide: true, stdin: "pipe", stdout: "pipe", stderr: "pipe",
	}) as unknown as Bun.Subprocess<"pipe", "pipe", "pipe">;
	let job;
	try {
		job = await createWindowsJobFor(randomBytes(24).toString("hex"), proc.pid);
		if (!job) throw new Error("Windows Job Object unavailable");
	} catch (error) {
		proc.kill();
		await proc.exited;
		throw error;
	}

	const plain = new DevServerLogWriter(start.logPath);
	const colour = new DevServerLogWriter(colourLogPath, {
		keepStyles: true, maxBytes: DEV_SERVER_COLOUR_LOG_MAX_BYTES, keepBytes: DEV_SERVER_COLOUR_LOG_KEEP_BYTES,
	});
	async function drain(stream: ReadableStream<Uint8Array>) {
		const decoder = new TextDecoder();
		for await (const chunk of stream) {
			const text = decoder.decode(chunk, { stream: true });
			plain.write(text);
			colour.write(text);
		}
	}
	let stopped = false;
	const drained = Promise.allSettled([drain(proc.stdout), drain(proc.stderr)]);
	const exited = proc.exited.then(async code => {
		// A surviving descendant can keep a pipe open. End the job before awaiting EOF.
		job.closeForTreeTermination();
		await drained;
		plain.close();
		colour.close();
		if (!stopped) writeFileSync(exitFile, String(code));
	});
	return {
		pid: proc.pid,
		exited,
		async start() {
			// The script path is the gate. ASCII survives the console code page and avoids parsing a path as shell text.
			proc.stdin.write(Buffer.from(start.command).toString("base64") + "\n");
			await proc.stdin.end();
		},
		async stop() {
			stopped = true;
			job.closeForTreeTermination();
			await exited;
		},
	};
}
