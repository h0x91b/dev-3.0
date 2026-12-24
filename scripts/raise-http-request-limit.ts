/**
 * Electrobun `postBuild` step: make the packaged app start Bun with HTTP_REQUEST_LIMIT, then prove it.
 * The proof copies the launcher, the runtime and the limit into a small bundle whose app is a probe,
 * and counts how many requests are really open at once. Runs before macOS signing seals main.js.
 */
import { spawnSync } from "node:child_process";
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { launchDotEnv, restartPrelude, withRestartPrelude } from "../src/bun/packaged-http-request-limit";
import { manifestOsForElectrobunOs, packagedRuntimePathIn } from "../src/bun/native-terminal-registry/host-images/package-layout";
import { HTTP_REQUEST_LIMIT } from "../src/shared/http-request-limit";

const PROOF_TIMEOUT_MS = 90_000;
/** A burst of connections can lose SYNs, and the system sends them again only after seconds. */
const ARRIVAL_DEADLINE_MS = 45_000;

const buildDir = process.env.ELECTROBUN_BUILD_DIR;
if (!buildDir || !existsSync(buildDir)) {
	throw new Error(`ELECTROBUN_BUILD_DIR is missing (${buildDir ?? "unset"}): run this through scripts.postBuild in electrobun.config.ts.`);
}
const os = manifestOsForElectrobunOs(process.env.ELECTROBUN_OS);
const mac = os === "darwin";
const runtimes = readdirSync(buildDir, { withFileTypes: true })
	.filter((entry) => entry.isDirectory())
	.map((entry) => packagedRuntimePathIn(os, join(buildDir, entry.name)))
	.filter((path): path is string => path !== null);
if (runtimes.length !== 1) throw new Error(`Expected one app bundle with a Bun runtime under ${buildDir}; found ${runtimes.length}.`);
const runtime = runtimes[0];
const runtimeDir = dirname(runtime);

if (mac) {
	const mainJs = join(runtimeDir, "..", "Resources", "main.js");
	writeFileSync(mainJs, withRestartPrelude(readFileSync(mainJs, "utf8")));
} else {
	writeFileSync(join(runtimeDir, ".env"), launchDotEnv());
}

/** Holds every request open until the limit is reached and no more arrive, so the peak is Bun's limit and not a matter of timing. */
const probe = (resultPath: string) => `
import { writeFileSync } from "node:fs";
const wanted = ${HTTP_REQUEST_LIMIT + 64};
let open = 0, lastArrival = Date.now(), release;
const released = new Promise((resolve) => { release = resolve; });
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", idleTimeout: 0, async fetch() {
	open++; lastArrival = Date.now();
	await released;
	return new Response("ok");
} });
const all = Promise.all(Array.from({ length: wanted }, () => fetch(server.url).then((r) => r.text())));
all.catch((error) => { writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify({ peak: open, error: String(error) })); process.exit(1); });
const deadline = Date.now() + ${ARRIVAL_DEADLINE_MS};
while (open < ${HTTP_REQUEST_LIMIT} ? Date.now() < deadline : Date.now() - lastArrival < 1500) await Bun.sleep(50);
const peak = open;
release();
await all;
writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify({ peak, bun: Bun.version }));
process.exit(0);
`;

const lab = mkdtempSync(join(tmpdir(), "dev3-http-limit-"));
try {
	const labRuntimeDir = join(lab, basename(runtimeDir));
	mkdirSync(labRuntimeDir);
	mkdirSync(join(lab, "Resources"));
	const launcherName = os === "win32" ? "launcher.exe" : "launcher";
	for (const name of [launcherName, basename(runtime), ...(mac ? [] : [".env"])]) {
		copyFileSync(join(runtimeDir, name), join(labRuntimeDir, name), constants.COPYFILE_FICLONE);
	}
	const resultPath = join(lab, "result.json");
	writeFileSync(join(lab, "Resources", "main.js"), `// @bun\n${mac ? restartPrelude() : ""}${probe(resultPath)}`);

	const run = spawnSync(join(labRuntimeDir, launcherName), [], { cwd: lab, encoding: "utf8", timeout: PROOF_TIMEOUT_MS, windowsHide: true });
	const result = existsSync(resultPath) ? (JSON.parse(readFileSync(resultPath, "utf8")) as { peak: number; bun?: string; error?: string }) : null;
	if (result?.peak !== HTTP_REQUEST_LIMIT || result.error) {
		throw new Error(
			`The packaged app should open ${HTTP_REQUEST_LIMIT} HTTP requests at once; the probe saw ${JSON.stringify(result)} ` +
				`(launcher exit ${run.status ?? run.signal ?? "none"}).\nstdout: ${run.stdout}\nstderr: ${run.stderr}`,
		);
	}
	console.log(`[http-request-limit] ${result.peak} requests open at once through the packaged launcher (Bun ${result.bun})`);
} finally {
	rmSync(lab, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

export {};
