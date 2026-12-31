import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

/** Runs the website's inline head scripts, up to the gtag setup, as a visitor arriving from `referrer`. */
function analyticsReferrer(referrer: string) {
	const site = new DOMParser().parseFromString(read("docs/index.html"), "text/html");
	const code = [...site.querySelectorAll("head script:not([src]):not([type])")].map((script) => script.textContent).join("\n");
	const document = Object.create({ referrer });
	const window: { dataLayer?: IArguments[] } = {};
	const dataLayer: IArguments[] = [];
	window.dataLayer = dataLayer;
	new Function("window", "document", "location", "dataLayer", code)(window, document, new URL("https://dev3.h0x91b.com/"), dataLayer);
	const set = dataLayer.map((args) => Array.from(args)).find(([command]) => command === "set");
	return { sent: (set?.[1] as { page_referrer: string }).page_referrer, readable: document.referrer as string };
}

describe("referrer privacy", () => {
	it("keeps a dev3 tunnel address away from the website's analytics tags, and only that", () => {
		expect(analyticsReferrer("https://Some-Words.TryCloudflare.com/")).toEqual({ sent: "", readable: "" });
		expect(analyticsReferrer("https://nottrycloudflare.com/a").sent).toBe("https://nottrycloudflare.com");
	});
});
