import { type CliVersion, parseCliVersion } from "../shared/agent-model-cli-requirements";
import { binaryFingerprint } from "./binary-fingerprint";
import { createLogger } from "./logger";
import { spawn } from "./spawn";

const log = createLogger("claude-version");
const PROBE_TIMEOUT_MS = 3_000;
const probes = new Map<string, { fingerprint: string; probe: Promise<CliVersion | null> }>();

/** `claude --version`, asked once per binary on disk. Starts no session. Null when it cannot be told. */
export function detectClaudeVersion(binary = "claude"): Promise<CliVersion | null> {
	const fingerprint = binaryFingerprint(binary);
	const hit = probes.get(binary);
	if (hit?.fingerprint === fingerprint) return hit.probe;
	const probe = run(binary);
	probes.set(binary, { fingerprint, probe });
	// A busy machine's timeout is no answer about the binary: the next launch asks again.
	void probe.then((version) => {
		if (!version && probes.get(binary)?.probe === probe) probes.delete(binary);
	});
	return probe;
}

async function run(binary: string): Promise<CliVersion | null> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let proc: ReturnType<typeof spawn> | undefined;
	try {
		proc = spawn([binary, "--version"], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
		const output = await Promise.race([
			new Response(proc.stdout as ReadableStream).text(),
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error(`no answer in ${PROBE_TIMEOUT_MS} ms`)), PROBE_TIMEOUT_MS);
			}),
		]);
		return parseCliVersion(output);
	} catch (error) {
		try {
			proc?.kill(9);
		} catch {
			// Already gone.
		}
		log.warn("Claude version probe failed", { error: String(error) });
		return null;
	} finally {
		clearTimeout(timer);
	}
}
