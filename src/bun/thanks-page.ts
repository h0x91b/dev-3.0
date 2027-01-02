/**
 * The thanks page of a brand-new desktop install, opened in the user's browser once, ever.
 *
 * Skipping is always the safe answer: any doubt about who started this launch, or whether
 * dev3 ran here before, means no page. A claimed page is never retried.
 */
import { closeSync, fsyncSync, mkdirSync, openSync } from "node:fs";
import { resolveUserHome } from "../shared/user-home";
import { createLogger } from "./logger";
import { startedInsideDev3Pane } from "./pane-launch-env";
import { spawn } from "./spawn";

const log = createLogger("thanks-page");

/** Additive file in the data root; its existence is the whole claim. */
const THANKS_CLAIM_FILE = "thanks-page-claimed";

const OS_NAMES: Partial<Record<NodeJS.Platform, string>> = { darwin: "macos", win32: "windows", linux: "linux" };

/** Set by CI, a remote shell, a dev or test launch, or an agent. Any of them: not a person's first start. */
const UNATTENDED_ENV = [
	"CI", "GITHUB_ACTIONS", "TF_BUILD", "SSH_CONNECTION", "SSH_TTY", "VITEST",
	// Not every DEV3_ key: a packaged launch sets DEV3_HTTP_LIMIT_RESTARTED itself.
	"DEV3_HOME", "DEV3_HEADLESS", "DEV3_FRESH_START", "DEV3_QA_SCOPE", "DEV3_READY_MARKER_FILE",
	"DEV3_AGENT_PROOF", "DEV3_CHAT_PROOF",
	"CLAUDECODE", "CODEX_THREAD_ID", "CURSOR_AGENT", "GEMINI_CLI", "AI_AGENT",
];

export interface ThanksPageLaunch {
	/** The data root did not exist before this process started. */
	freshDataHome: boolean;
	dev3Home: string;
	buildChannel: string;
	platform: NodeJS.Platform;
	/** The environment as the launch handed it over, before startup strips or imports anything. */
	env: Readonly<Record<string, string | undefined>>;
	/** The home of the OS account; a different `$HOME` is a redirected one. */
	accountHome: string;
	/** The telemetry verdict, asked now and again when sending. */
	optedOut: () => boolean;
	open: (url: string) => boolean;
}

/** No shell on any platform: Electrobun's Linux fallback runs `system()`, so Linux starts the opener itself. */
export function openInDefaultBrowser(url: string, platform: NodeJS.Platform, openExternal: (url: string) => boolean): boolean {
	if (platform !== "linux") return openExternal(url);
	spawn(["xdg-open", url], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).unref();
	return true;
}

/** Atomic across processes, and on disk before anything is dispatched. */
function claim(dev3Home: string): boolean {
	try {
		mkdirSync(dev3Home, { recursive: true });
		const fd = openSync(`${dev3Home}/${THANKS_CLAIM_FILE}`, "wx", 0o600);
		try {
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		return true;
	} catch (err) {
		log.info("The thanks page is not claimed by this launch", { error: String(err) });
		return false;
	}
}

/**
 * Call once, first thing in the desktop start. Returns the send step, to run when the
 * environment's opt-outs are all in place, or null when this launch must not send.
 */
export function claimThanksPage(launch: ThanksPageLaunch): (() => void) | null {
	const os = OS_NAMES[launch.platform];
	const home = resolveUserHome(launch.env);
	const sameHome = launch.platform === "win32"
		? home.toLowerCase() === launch.accountHome.toLowerCase()
		: home === launch.accountHome;
	// Linux without a display has no browser to show it in, however the app was started.
	const headlessLinux = launch.platform === "linux" && !launch.env.DISPLAY && !launch.env.WAYLAND_DISPLAY;
	if (
		!launch.freshDataHome
		|| !os
		|| headlessLinux
		|| (launch.buildChannel !== "stable" && launch.buildChannel !== "canary")
		|| !sameHome
		|| startedInsideDev3Pane({ ...launch.env })
		|| UNATTENDED_ENV.some((key) => launch.env[key])
		|| launch.optedOut()
		|| !claim(launch.dev3Home)
	) return null;

	// A fixed address: nothing about the install or the user goes into it.
	const url = `https://dev3.h0x91b.com/thanks/?from=app&os=${os}`;
	let done = false;
	return () => {
		if (done) return;
		done = true;
		if (launch.optedOut()) return;
		try {
			if (!launch.open(url)) log.warn("The default browser did not open the thanks page");
		} catch (err) {
			log.warn("The default browser did not open the thanks page", { error: String(err) });
		}
	};
}
