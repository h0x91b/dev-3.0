/** The mesh's own Cloudflare Quick Tunnel: a process and a local port of its own, never the ones of the web access. */
import { tunnelManager } from "../cloudflare-tunnel";
import { resolveRemoteTunnelProvider } from "../tunnel-provider";
import { whichSync } from "../which";
import type { TunnelOpener } from "./tunnel-route";

const ID = "mesh";
/** Another member names the address to dial. It must be a tunnel, never some host of this network, and never `xn--…`. */
const TUNNEL_ADDRESS = /^wss:\/\/[a-z0-9]+(-[a-z0-9]+)*\.trycloudflare\.com\/[0-9a-f]{64}$/;
const PROBLEM_KEPT_MS = 30_000;

export class CloudflareOpener implements TunnelOpener {
	private checked: { at: number; problem: ReturnType<TunnelOpener["problem"]> } | null = null;

	/** A person who set a command of their own may do so because cloudflared is not allowed on this network. */
	problem(): ReturnType<TunnelOpener["problem"]> {
		if (!this.checked || Date.now() - this.checked.at > PROBLEM_KEPT_MS) {
			const problem = resolveRemoteTunnelProvider().kind !== "cloudflare" ? "own-command" : whichSync("cloudflared") ? null : "no-cloudflared";
			this.checked = { at: Date.now(), problem };
		}
		return this.checked.problem;
	}

	open(targetPort: number): void {
		void tunnelManager.start({ id: ID, kind: "mesh", targetPort, targetHost: "127.0.0.1", callerRetries: true });
	}

	url(): string | null {
		const entry = tunnelManager.get(ID);
		return entry?.state === "connected" && entry.url ? entry.url.replace(/^https:/, "wss:") : null;
	}

	failed(): boolean {
		return tunnelManager.get(ID) === undefined;
	}

	close(): void {
		tunnelManager.stop(ID);
	}

	accepts(url: string): boolean {
		return TUNNEL_ADDRESS.test(url) && URL.canParse(url);
	}
}
