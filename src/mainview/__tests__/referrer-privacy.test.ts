import { readFileSync } from "node:fs";
import { join } from "node:path";

const code = readFileSync(join(process.cwd(), "docs/site-analytics.js"), "utf8");
const origin = "https://dev3.h0x91b.com";

/** Execute the site script without loading vendor code or contacting Google. */
function visit(path: string, referrer = "", navigator = {}) {
	const location = new URL(path, origin);
	const tags: string[] = [];
	const document = Object.assign(Object.create({ referrer }), {
		createElement: () => ({}),
		head: { append: (script: HTMLScriptElement) => tags.push(script.src) },
	});
	const window: { dataLayer?: IArguments[] } = {};
	const history = { replaceState: (_state: unknown, _title: string, url: string) => { location.href = new URL(url, location).href; } };
	new Function("window", "document", "location", "navigator", "history", code)(window, document, location, navigator, history);
	const commands = (window.dataLayer ?? []).map((args) => Array.from(args));
	// The automatic page_view uses only settings in place at the first config.
	const configured = commands.findIndex(([command]) => command === "config");
	const settings = commands.slice(0, configured).find(([command]) => command === "set")?.[1];
	const events = commands.filter(([command]) => command === "event");
	return { settings, events, tags, readable: document.referrer, url: location.href };
}

describe("site analytics privacy", () => {
	it("hides private tunnels and query data without losing campaign attribution", () => {
		const home = visit("/?utm_source=mail&gclid=click&utm_term=a%40b&secret=hidden#private", "https://Some-Words.TryCloudflare.com/");
		expect(home.readable).toBe("");
		expect(home.settings).toEqual({ page_referrer: "", page_location: `${origin}/?utm_source=mail&gclid=click`, site_version: expect.any(String) });
		expect(visit("/", "https://nottrycloudflare.com/a").settings.page_referrer).toBe("https://nottrycloudflare.com");
	});

	it("counts an app visit once, without adding an identity or counting a reload", () => {
		const first = visit("/thanks/?from=app&os=windows");
		expect(first.tags).toEqual(["https://www.googletagmanager.com/gtag/js?id=G-L1NSQH6FGY"]);
		expect(first.events).toEqual([["event", "install_thanks_view", { install_os: "windows", send_to: "G-L1NSQH6FGY" }]]);
		expect(first.settings).toEqual({ page_location: `${origin}/thanks/`, page_referrer: "", site_version: visit("/").settings.site_version });
		expect(visit(first.url).events).toEqual([]);
		expect(visit("/thanks/?from=app&os=private").events).toEqual([]);
		expect(visit("/thanks/?os=linux").events).toEqual([]);
	});

	it("never loads tags or queues visits during automation, local previews or opt-out", () => {
		const path = "/thanks/?from=app&os=linux";
		for (const result of [visit(path, "", { webdriver: true }), visit(`http://localhost${path}`), visit("/?qa=1"), visit(path, "", { doNotTrack: "1" })]) {
			expect(result.tags).toEqual([]);
			expect(result.events).toEqual([]);
		}
	});
});
