/**
 * Drives the real posthog-js with the transport replaced and reads the bytes it would
 * send. A mocked SDK cannot show this leak: the options we pass were always correct,
 * and the SDK sent the clicked address anyway.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { CaptureResult } from "posthog-js";
import { scrubCapturedEvent } from "../posthog-privacy";

vi.unmock("../posthog");

const LINK = "https://media.example.test/PATHSECRET/clip.mp4?sig=QUERYSECRET#FRAGSECRET";
const EVERY_CHANNEL_ON = {
	autocapture_opt_out: false,
	elementsChainAsString: false,
	hasFeatureFlags: true,
	heatmaps: true,
	logs: { captureConsoleLogs: true },
};

interface Sent { url: string; text: string }
const sent: Sent[] = [];
let sending: Promise<unknown> = Promise.resolve();

async function readBody(body: unknown): Promise<string> {
	if (body == null) return "";
	const text = typeof body === "string" ? body : await (body as Blob).text();
	return text.startsWith("data=") ? Buffer.from(decodeURIComponent(text.slice(5)), "base64").toString("utf8") : text;
}

function record(url: string, body: unknown): void {
	sending = sending.then(async () => sent.push({ url, text: await readBody(body) }));
}

function events(): CaptureResult[] {
	return sent.flatMap(({ url, text }) => {
		if (!url.includes("/e/")) return [];
		const body = JSON.parse(text);
		return Array.isArray(body) ? body : [body];
	});
}

async function flush(): Promise<void> {
	window.dispatchEvent(new Event("pagehide"));
	await sending;
}

function click(selector: string): void {
	document.querySelector(selector)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

const preventNavigation = (event: Event) => event.preventDefault();

let client: typeof import("../posthog").default;

beforeAll(async () => {
	vi.resetModules();
	vi.stubEnv("VITE_POSTHOG_KEY", "phc_fixture");
	vi.stubEnv("VITE_POSTHOG_HOST", "https://posthog.test");
	vi.stubGlobal("XMLHttpRequest", undefined);
	vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
		record(String(url), init?.body);
		return new Response(JSON.stringify(String(url).includes("/config") ? EVERY_CHANNEL_ON : { flags: {} }), { status: 200 });
	}));
	// posthog-js drops every event of an automated browser, which would pass this suite for nothing.
	Object.defineProperty(navigator, "webdriver", { configurable: true, value: false });
	Object.defineProperty(navigator, "sendBeacon", {
		configurable: true,
		value: (url: string, body: unknown) => { record(url, body); return true; },
	});
	localStorage.setItem("ph_phc_fixture_posthog", JSON.stringify({
		distinct_id: "anon",
		$device_id: "anon",
		$initial_person_info: { r: "$direct", u: "https://old.test/?project=STALESECRET" },
	}));
	window.history.replaceState({}, "", "/?project=PROJECTSECRET");
	document.title = "TITLESECRET";
	document.body.innerHTML = `
		<a id="external" href="${LINK}" title="ATTRSECRET"><span id="nested">TEXTSECRET</span></a>
		<a id="internal" href="/file/PATHSECRET/a.txt?sig=QUERYSECRET">x</a>
		<a id="mail" href="mailto:MAILSECRET@example.test">x</a>`;
	// The SDK cannot walk happy-dom's NamedNodeMap: it throws, and swallows the click with it.
	for (const element of [document.body, ...document.body.querySelectorAll("*")]) {
		Object.defineProperty(element, "attributes", { configurable: true, value: [...element.attributes] });
	}
	document.addEventListener("click", preventNavigation);
	client = (await import("../posthog")).default;
	client.reloadFeatureFlags();
	await vi.waitFor(() => {
		click("#external");
		window.dispatchEvent(new Event("pagehide"));
		expect(events().some((event) => event.event === "$autocapture")).toBe(true);
	}, { timeout: 5000 });
	await vi.waitFor(() => expect(sent.some(({ url }) => url.includes("/flags"))).toBe(true), { timeout: 5000 });
});

afterAll(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	localStorage.clear();
	document.removeEventListener("click", preventNavigation);
	Reflect.deleteProperty(document.body, "attributes");
	Reflect.deleteProperty(navigator, "webdriver");
	Reflect.deleteProperty(navigator, "sendBeacon");
	window.history.replaceState({}, "", "/");
	document.title = "";
	document.body.innerHTML = "";
});

describe("what posthog-js puts on the wire", () => {
	it("carries no address, title or text of a clicked link, on any request", async () => {
		for (const selector of ["#nested", "#internal", "#mail"]) click(selector);
		client.capture("task_moved", { from_status: "todo", to_status: "completed" });
		await flush();
		const flagRequests = () => sent.filter(({ url }) => url.includes("/flags"));
		const before = flagRequests().length;
		client.reloadFeatureFlags();
		await vi.waitFor(() => expect(flagRequests().length).toBeGreaterThan(before), { timeout: 5000 });

		const wire = sent.map(({ url, text }) => `${url}\n${text}`).join("\n");
		expect(wire).not.toMatch(/SECRET/);
		expect(wire).not.toContain("example.test");
		expect(events().filter((event) => event.event === "$autocapture").length).toBeGreaterThanOrEqual(4);
	});

	it("still sends the click's shape and our own event properties", () => {
		const clicked = events().find((event) => String(event.properties.$elements_chain).startsWith("span:"));
		expect(clicked?.properties.$elements_chain).toMatch(/^span:nth-child="1"nth-of-type="1";a:nth-child="1"/);
		expect(clicked?.properties).toMatchObject({ $event_type: "click", token: "phc_fixture", distinct_id: "anon" });
		expect(events().find((event) => event.event === "task_moved")?.properties)
			.toMatchObject({ from_status: "todo", to_status: "completed" });
	});

	it("sends nothing more once the user opts out", async () => {
		await flush();
		client.opt_out_capturing();
		const before = sent.length;
		click("#external");
		client.capture("task_moved", {});
		await flush();
		expect(sent.length).toBe(before);
	});
});

describe("scrubCapturedEvent", () => {
	const scrubbed = (properties: Record<string, unknown>) =>
		scrubCapturedEvent({ uuid: "u", event: "e", properties })?.properties;

	it("reads past quotes and separators a link may contain", () => {
		const href = String.raw`https://x.test/\"nth-child=\"1\"nth-of-type=\"1\";a:href=\"SECRET`;
		expect(scrubbed({ $elements_chain: `a:attr__href="${href}"href="${href}"nth-child="2"nth-of-type="1";p:nth-child="1"nth-of-type="1"` }))
			.toEqual({ $elements_chain: 'a:nth-child="2"nth-of-type="1";p:nth-child="1"nth-of-type="1"' });
	});

	it("drops a chain whose shape it does not know", () => {
		expect(scrubbed({ $elements_chain: 'a:href="https://x.test/SECRET"' })).toEqual({});
	});

	it("reaches nested events, exception text and person properties", () => {
		const timestamp = new Date(0);
		const event = scrubCapturedEvent({
			uuid: "u",
			event: "$exception",
			timestamp,
			properties: {
				$web_vitals_LCP_event: { value: 12, $current_url: LINK },
				$exception_list: [{ type: "Error", value: `load ${LINK} failed at /Users/me/acme/a.ts` }],
			},
			$set_once: { $initial_current_url: LINK, plan: "free" },
		});
		expect(event).toEqual({
			uuid: "u",
			event: "$exception",
			timestamp,
			properties: {
				$web_vitals_LCP_event: { value: 12 },
				$exception_list: [{ type: "Error", value: "load … failed at …/a.ts" }],
			},
			$set_once: { plan: "free" },
		});
	});
});
