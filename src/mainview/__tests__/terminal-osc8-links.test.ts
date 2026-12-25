import { describe, it, expect, vi } from "vitest";
import { createOsc8Tracker, createOsc8LinkProvider, safeHttpUri, safeFileUri, safeOsc8Uri, fileUriToLocalPath, type HyperlinkLine } from "../terminal-osc8-links";
import type { ILink } from "ghostty-web";

const ESC = "\x1b";
const ST = `${ESC}\\`;

function osc8(uri: string, params = ""): string {
	return `${ESC}]8;${params};${uri}${ST}`;
}

describe("createOsc8Tracker", () => {
	it("maps the visible label to the URI of an ST-terminated link", () => {
		const t = createOsc8Tracker();
		t.feed(`See ${osc8("https://example.com/pr/3226")}#3226${osc8("")} for details`);
		expect(t.uriFor("#3226")).toBe("https://example.com/pr/3226");
	});

	it("survives chunk splits in the middle of the escape and of the label", () => {
		const t = createOsc8Tracker();
		const full = `${osc8("https://split.example")}#42${osc8("")}`;
		for (const c of full) t.feed(c);
		expect(t.uriFor("#42")).toBe("https://split.example");
	});

	it("a label seen with two different URIs resolves to nothing (anti-spoof)", () => {
		// Terminal content is untrusted: a later hostile line re-using an
		// earlier label must kill the mapping, never retarget the old link.
		const t = createOsc8Tracker();
		t.feed(`${osc8("https://trusted.example/pr/1")}#1${osc8("")}`);
		t.feed(`log: ${osc8("https://evil.example/phish")}#1${osc8("")}`);
		expect(t.uriFor("#1")).toBeUndefined();
	});

	it("a poisoned label stays dead even when the original URI is re-fed", () => {
		const t = createOsc8Tracker();
		t.feed(`${osc8("https://a.dev")}#1${osc8("")}${osc8("https://b.dev")}#1${osc8("")}`);
		t.feed(`${osc8("https://a.dev")}#1${osc8("")}`);
		expect(t.uriFor("#1")).toBeUndefined();
	});
});

function lineOf(text: string, ids: number[]): HyperlinkLine {
	return {
		length: text.length,
		getCell(x: number) {
			if (x < 0 || x >= text.length) return undefined;
			return {
				getCode: () => text.charCodeAt(x),
				getHyperlinkId: () => ids[x] ?? 0,
			};
		},
	};
}

function collectLinks(
	rows: Record<number, HyperlinkLine>,
	uriFor: (label: string) => string | undefined,
	y: number,
	onActivate = vi.fn(),
	isRowWrapped?: (row: number) => boolean | undefined,
): { links: ILink[]; onActivate: ReturnType<typeof vi.fn> } {
	const provider = createOsc8LinkProvider({ getLine: (row) => rows[row], isRowWrapped, uriFor, onActivate });
	let links: ILink[] = [];
	provider.provideLinks(y, (found) => {
		links = found ?? [];
	});
	return { links, onActivate };
}

describe("createOsc8LinkProvider", () => {
	it("activates the link under the cursor, not the ILink it was handed", () => {
		// ghostty-web keys its link cache by hyperlink id and gives every OSC 8
		// link on screen the same id, so a click in row 1 arrives carrying the
		// ILink built for row 0. The cell under the cursor has to win, or the
		// hover tooltip promises one target and the click opens another.
		const rows: Record<number, HyperlinkLine> = {
			0: lineOf("ONE", [1, 1, 1]),
			1: lineOf("TWO", [1, 1, 1]),
		};
		const uriFor = (label: string) =>
			label === "ONE" ? "file:///tmp/one.txt" : label === "TWO" ? "file:///tmp/two.txt" : undefined;
		const onActivate = vi.fn();
		const provider = createOsc8LinkProvider({
			getLine: (row) => rows[row],
			isRowWrapped: () => false,
			uriFor,
			cellFromEvent: () => ({ y: 1, x: 0 }),
			onActivate,
		});
		let links: ILink[] = [];
		provider.provideLinks(0, (found) => {
			links = found ?? [];
		});
		expect(links[0].text).toBe("file:///tmp/one.txt");
		links[0].activate(new MouseEvent("click", { metaKey: true }));
		expect(onActivate).toHaveBeenCalledWith("file:///tmp/two.txt", expect.anything());
	});

	it("drops unknown labels and unsafe URIs", () => {
		const text = "#9 evil";
		const ids = [1, 1, 0, 3, 3, 3, 3];
		const { links } = collectLinks(
			{ 0: lineOf(text, ids) },
			(l) => (l === "evil" ? "javascript:alert(1)" : undefined),
			0,
		);
		expect(links).toHaveLength(0);
	});

	it("a poisoned URL-shaped label resolves to its own visible text", () => {
		// uriFor returns undefined (label collision poisoned the map); the
		// text IS the destination, so what you see is where you go.
		const text = "https://ok.dev/path";
		const { links } = collectLinks({ 0: lineOf(text, text.split("").map(() => 1)) }, () => undefined, 0);
		expect(links).toHaveLength(1);
		expect(links[0].text).toBe("https://ok.dev/path");
	});
});

describe("safeHttpUri", () => {
	it("rejects non-http(s) schemes, mailto included (dead click on desktop)", () => {
		expect(safeHttpUri("file:///etc/passwd")).toBeUndefined();
		expect(safeHttpUri("javascript:alert(1)")).toBeUndefined();
		expect(safeHttpUri("mailto:a@b.dev")).toBeUndefined();
	});

	it("rejects URLs smuggling control characters past a prefix check", () => {
		// Browsers strip the raw newline while parsing, landing on evil.example.
		expect(safeHttpUri("https://ok.dev\n@evil.example")).toBeUndefined();
		expect(safeHttpUri("https://ok.dev/\x00x")).toBeUndefined();
		expect(safeHttpUri("https://ok.dev/a b")).toBeUndefined();
	});
});

describe("safeFileUri", () => {
	it("rejects remote hosts, other schemes, and control characters", () => {
		expect(safeFileUri("file://evil.example/share/x")).toBeUndefined();
		expect(safeFileUri("https://a.dev")).toBeUndefined();
		expect(safeFileUri("file:///tmp/a b.png")).toBeUndefined();
		expect(safeFileUri("file:///tmp/a\nb.png")).toBeUndefined();
	});
});

describe("fileUriToLocalPath", () => {
	it("rejects a path whose decoding re-introduces a control character", () => {
		// safeFileUri sees the encoded form and passes it; the NUL and the
		// newline only exist after decodeURIComponent. A space is legitimate.
		expect(fileUriToLocalPath("file:///tmp/a%00b")).toBeUndefined();
		expect(fileUriToLocalPath("file:///tmp/a%0Ab")).toBeUndefined();
		expect(fileUriToLocalPath("file:///tmp/a%20b")).toEqual({ path: "/tmp/a b" });
	});
});

describe("safeDeepLinkUri", () => {
	it("is the only non-web scheme an OSC 8 link may carry", () => {
		expect(safeOsc8Uri("dev3://task/t1")).toBe("dev3://task/t1");
		expect(safeOsc8Uri("https://example.com")).toBe("https://example.com");
		expect(safeOsc8Uri("file:///tmp/a.ts")).toBe("file:///tmp/a.ts");
		for (const hostile of ["javascript:alert(1)", "vscode://file/tmp/a", "smb://host/share", "data:text/html,x"]) {
			expect(safeOsc8Uri(hostile)).toBeUndefined();
		}
	});
});
