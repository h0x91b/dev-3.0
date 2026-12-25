import { describe, expect, it } from "vitest";
import { textArtifactHtml } from "../text-artifact";

function render(markdown: string): string {
	const html = textArtifactHtml(markdown, ".md", "t");
	return html.slice(html.indexOf('<main class="dev3-text">'));
}

describe("textArtifactHtml — Markdown extras", () => {
	it("rebuilds <details>/<summary> without any attribute and keeps everything else inert", () => {
		const html = render([
			'<details open onclick="evil()">',
			"<summary onmouseover=x>Click **me** <img src=x onerror=alert(1)></summary>",
			"",
			"Body",
			"",
			"</details>",
			"",
			'<details data-open="1"><summary>closed</summary>inline <script>bad()</script></details>',
		].join("\n"));

		expect(html).toContain("<details open>\n<summary>Click <strong>me</strong> &lt;img src=x onerror=alert(1)&gt;</summary>");
		expect(html).toContain("<details><summary>closed</summary>inline &lt;script&gt;bad()&lt;/script&gt;</details>");
		expect(html).not.toMatch(/onclick|onmouseover|data-open|<img|<script/);
	});
});
