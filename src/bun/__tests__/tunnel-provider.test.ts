import { describe, it, expect, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	loadSettingsSync: vi.fn(),
}));

vi.mock("../settings", () => ({
	loadSettingsSync: mocks.loadSettingsSync,
}));

import { GENERIC_TUNNEL_URL_REGEX, buildCustomTunnelArgv, extractTunnelUrl, resolveRemoteTunnelProvider } from "../tunnel-provider";

describe("resolveRemoteTunnelProvider", () => {
	it("fails closed on a blank custom command instead of falling back to cloudflare", () => {
		// The user this feature exists for is on a network that forbids
		// cloudflared — a fumbled command must never silently start one.
		const provider = resolveRemoteTunnelProvider({ remoteTunnel: { provider: "custom", command: "  " } });
		expect(provider.kind).toBe("misconfigured");
		expect(provider.command).toBeNull();
	});
});

describe("GENERIC_TUNNEL_URL_REGEX / extractTunnelUrl", () => {
	it("scrapes the first https URL from typical tunnel CLI output", () => {
		const cases: Array<[string, string]> = [
			// ngrok --log stdout
			[
				't=2026-08-23 lvl=info msg="started tunnel" obj=tunnels name=command_line addr=http://localhost:3000 url=https://a1b2.ngrok-free.app',
				"https://a1b2.ngrok-free.app",
			],
			// cloudflared banner style
			["INF |  https://random-words.trycloudflare.com  |", "https://random-words.trycloudflare.com"],
			// plain "Public: <url>" style
			["   Public: https://me-app.tunnel.example.com", "https://me-app.tunnel.example.com"],
			// URL with a port
			["forwarding https://host.example.net:8443 -> localhost", "https://host.example.net:8443"],
			// Tailscale Funnel prints a trailing slash — the shape that used to scrape to null
			["https://machine.tailnet.ts.net/", "https://machine.tailnet.ts.net/"],
			// URL with a path
			["Public: https://x.corp.example.com/app", "https://x.corp.example.com/app"],
		];
		for (const [line, expected] of cases) {
			expect(extractTunnelUrl(line, GENERIC_TUNNEL_URL_REGEX)).toBe(expected);
		}
		// Non-https output lines never match.
		expect(extractTunnelUrl("listening on http://localhost:3000", GENERIC_TUNNEL_URL_REGEX)).toBeNull();
	});
});

describe("buildCustomTunnelArgv", () => {
	it("substitutes {port}, runs under the shell, and execs a plain command", () => {
		const argv = buildCustomTunnelArgv("ngrok http {port} --log stdout", 18590);
		if (process.platform === "win32") {
			expect(argv).toEqual(["cmd", "/c", "ngrok http 18590 --log stdout"]);
		} else {
			// exec replaces the wrapper sh, so kill() reaches the tunnel itself and
			// the pid recorded for the self-update handoff is the real tunnel.
			expect(argv).toEqual(["sh", "-c", "exec ngrok http 18590 --log stdout"]);
		}
		// Every occurrence of {port} is substituted.
		expect(buildCustomTunnelArgv("tunnel {port} --name app-{port}", 4242)[2]).toContain("tunnel 4242 --name app-4242");
	});

	it("leaves a quoted line untouched — regex word-splitting would splice exec into the quotes", () => {
		if (process.platform === "win32") return;
		// FOO="a b" used to become FOO="a exec b" — the value silently corrupted.
		expect(buildCustomTunnelArgv('FOO="a b" tunnel {port}', 3000)[2]).toBe('FOO="a b" tunnel 3000');
		// A quoted path already works without exec: sh execs a lone simple command itself.
		expect(buildCustomTunnelArgv('"/opt/my tools/tunnel.sh" {port}', 3000)[2]).toBe('"/opt/my tools/tunnel.sh" 3000');
	});
});
