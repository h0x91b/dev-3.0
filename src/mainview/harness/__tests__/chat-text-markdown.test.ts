import { blockMarkdown, rangeMarkdown } from "../chat-text-markdown";

const REPLY = `<div data-chat-text="" data-reply-quote="">
	<p>Need <strong>sales data</strong>, <em>search queries</em> and <code>reviews.csv</code> — see <a href="https://example.com/docs">the docs</a>.</p>
	<h2>Steps</h2>
	<ol>
		<li>Export <strong>90 days</strong>.</li>
		<li>Drop duplicates:
			<ul><li>by <code>order_id</code>;</li><li>by date.</li></ul>
		</li>
		<li>Compare categories.</li>
	</ol>
	<div class="dev3-reply-code"><div data-quote-skip=""><span>typescript</span><button>Copy</button></div><div data-streamdown="code-block" data-language="ts"><pre><code>const windowDays = 90; // window
const minOrders  = 50;</code></pre></div></div>
	<table><thead><tr><th>Stage</th><th>Time</th></tr></thead><tbody><tr><td>Export</td><td>1 day</td></tr><tr><td>Analysis | review</td><td>2 days</td></tr></tbody></table>
	<blockquote><p>First quoted line.</p><p>Second quoted line.</p></blockquote>
</div>`;

function mount(): HTMLElement {
	const root = document.createElement("div");
	root.innerHTML = REPLY;
	document.body.replaceChildren(root);
	return root;
}

function textNode(root: HTMLElement, text: string): Text {
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.nodeValue?.includes(text)) return node as Text;
	throw new Error(`no text node with ${text}`);
}

/** From the start of `from` to the end of `to`, each a substring of one text node. */
function range(root: HTMLElement, from: string, to: string): Range {
	const start = textNode(root, from);
	const end = textNode(root, to);
	const r = document.createRange();
	r.setStart(start, start.nodeValue!.indexOf(from));
	r.setEnd(end, end.nodeValue!.indexOf(to) + to.length);
	return r;
}

describe("rangeMarkdown", () => {
	it("keeps emphasis, code and a link that the selection cuts through", () => {
		const root = mount();
		expect(rangeMarkdown(range(root, "sales", "the do"))).toBe("**sales data**, *search queries* and `reviews.csv` — see [the do](https://example.com/docs)");
	});

	it("keeps the mark of the element a selection sits inside", () => {
		const root = mount();
		expect(rangeMarkdown(range(root, "ales da", "ales da"))).toBe("**ales da**");
		expect(rangeMarkdown(range(root, "reviews", "reviews"))).toBe("`reviews`");
	});

	it("writes a heading and the selected list items with their own numbers and nesting", () => {
		const root = mount();
		expect(rangeMarkdown(range(root, "Steps", "Drop duplicates:"))).toBe("## Steps\n\n1. Export **90 days**.\n2. Drop duplicates:");
		expect(rangeMarkdown(range(root, "Drop", "by date."))).toBe("2. Drop duplicates:\n   - by `order_id`;\n   - by date.");
		expect(rangeMarkdown(range(root, "by date.", "Compare"))).toBe("- by date.\n3. Compare");
		expect(rangeMarkdown(range(root, "Export", "90 da"))).toBe("Export **90 da**");
	});

	it("turns part of one code line into a code span and several lines into a fence with the language", () => {
		const root = mount();
		expect(rangeMarkdown(range(root, "windowDays", "= 90;"))).toBe("`windowDays = 90;`");
		expect(rangeMarkdown(range(root, "const windowDays", "minOrders"))).toBe("```ts\nconst windowDays = 90; // window\nconst minOrders\n```");
	});

	it("writes the selected rows under the table's header, escaping pipes", () => {
		const root = mount();
		expect(rangeMarkdown(range(root, "Analysis", "2 days"))).toBe("| Stage | Time |\n| --- | --- |\n| Analysis \\| review | 2 days |");
	});

	it("keeps a quote a quote and leaves out hidden chrome", () => {
		const root = mount();
		expect(rangeMarkdown(range(root, "First quoted", "Second quoted line."))).toBe("> First quoted line.\n>\n> Second quoted line.");
		expect(rangeMarkdown(range(root, "Compare", "First quoted"))).not.toContain("typescript");
		expect(rangeMarkdown(range(root, "Compare", "First quoted"))).not.toContain("Copy");
	});
});

describe("highlighted code", () => {
	it("joins block-level line spans with newlines and keeps an empty line", () => {
		const root = document.createElement("div");
		root.innerHTML = `<div data-chat-text=""><div data-streamdown="code-block" data-language="py"><pre><code><span style="display: block"><span>a = 1</span></span><span style="display: block"></span><span style="display: block"><span>b</span><span> = 2</span></span></code></pre></div></div>`;
		document.body.replaceChildren(root);
		expect(blockMarkdown(root.querySelector("pre")!)).toBe("```py\na = 1\n\nb = 2\n```");
	});
});

describe("blockMarkdown", () => {
	it("writes the whole clicked block", () => {
		const root = mount();
		const item = root.querySelectorAll("ol > li")[1];
		expect(blockMarkdown(item)).toBe("2. Drop duplicates:\n   - by `order_id`;\n   - by date.");
		expect(blockMarkdown(root.querySelector("h2")!)).toBe("## Steps");
		expect(blockMarkdown(root.querySelector("pre")!)).toBe("```ts\nconst windowDays = 90; // window\nconst minOrders  = 50;\n```");
		expect(blockMarkdown(root.querySelector("table")!)).toBe("| Stage | Time |\n| --- | --- |\n| Export | 1 day |\n| Analysis \\| review | 2 days |");
		expect(blockMarkdown(root.querySelector("blockquote p")!)).toBe("> First quoted line.");
	});
});
