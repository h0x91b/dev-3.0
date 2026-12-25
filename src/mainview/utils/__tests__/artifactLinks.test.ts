import { installArtifactLinks } from "../artifactLinks";

// A fresh document per case: the installer registers a document-level listener,
// and a shared document would keep the previous case's handler — whose
// preventDefault makes every later handler bail as already-handled.
function harness(html: string) {
	const doc = document.implementation.createHTMLDocument("artifact");
	doc.body.innerHTML = html;
	const scrolled: unknown[] = [];
	installArtifactLinks({ document: doc, scrollTo: (...args: unknown[]) => scrolled.push(args) });
	return { doc, scrolled };
}

function click(doc: Document, selector: string) {
	const event = new MouseEvent("click", { bubbles: true, cancelable: true });
	doc.querySelector(selector)!.dispatchEvent(event);
	return event;
}

function spyScroll(doc: Document, selector: string): unknown[] {
	const target = doc.querySelector(selector)! as HTMLElement & { scrollIntoView: unknown };
	const calls: unknown[] = [];
	target.scrollIntoView = (arg: unknown) => calls.push(arg);
	return calls;
}

describe("artifact in-page anchors", () => {
	it("scrolls to the target instead of opening a tab on the app's own URL", () => {
		const { doc } = harness('<a id="jump" href="#section">go</a><h2 id="section">here</h2>');
		const calls = spyScroll(doc, "#section");
		expect(click(doc, "#jump").defaultPrevented).toBe(true);
		expect(calls).toEqual([{ block: "start", behavior: "smooth" }]);
	});

	// Everything that is not an in-page anchor stays with `<base target="_blank">`.
	it("leaves an external, relative or javascript: link to the frame", () => {
		const { doc } = harness('<a id="ext" href="https://example.com/">x</a>'
			+ '<a id="rel" href="report.html">y</a><a id="js" href="javascript:alert(1)">z</a>');
		for (const id of ["#ext", "#rel", "#js"]) expect(click(doc, id).defaultPrevented).toBe(false);
	});
});
