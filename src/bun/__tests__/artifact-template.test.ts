import {
	existsSync,
	mkdtempSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_SHARED_ARTIFACT_HTML_BYTES, resolveArtifactTemplate, type Project, type Task } from "../../shared/types";
import { ARTIFACT_TEMPLATE_FILES, ARTIFACT_TEMPLATE_VERSION } from "../../shared/artifact-template";
import {
	artifactTemplateDir,
	ensureArtifactTemplate,
	provisionArtifactStarter,
	seedCustomArtifactTemplate,
	ensureArtifactTemplateEnv,
} from "../artifact-template";

const tempDirs: string[] = [];

function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function project(path: string, kind?: "git" | "virtual"): Project {
	return { id: "project-1", name: "Example", path, kind } as Project;
}

function task(): Task {
	return { id: "12345678-1234-1234-1234-123456789abc", title: "Example" } as Task;
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("artifact template provisioning", () => {
	it("copies the bundled starter into a versioned task-local sibling of the worktree", () => {
		const root = tempDir("dev3-artifact-template-");
		const sourceDir = join(root, "bundle");
		const taskContainerDir = join(root, "task-container");
		mkdirSync(sourceDir, { recursive: true });
		writeFileSync(join(sourceDir, "index.html"), "<html>starter</html>");
		writeFileSync(join(sourceDir, "report.js"), "report");
		writeFileSync(join(sourceDir, "app.css"), "css");
		writeFileSync(join(sourceDir, "app.js"), "js");
		writeFileSync(join(sourceDir, "AUTHORING.md"), "Authoring guide");
		writeFileSync(join(sourceDir, "REFERENCE.md"), "Reference");
		writeFileSync(join(sourceDir, "dev3-icon.png"), "png");

		const result = ensureArtifactTemplate(project("/repo"), task(), {
			sourceDir,
			taskContainerDir,
		});

		expect(result).toBe(join(taskContainerDir, `artifact-template-v${ARTIFACT_TEMPLATE_VERSION}`));
		expect(readFileSync(join(result, "index.html"), "utf8")).toBe("<html>starter</html>");
		expect(readFileSync(join(result, "report.js"), "utf8")).toBe("report");
		expect(readFileSync(join(result, "app.css"), "utf8")).toBe("css");
		expect(readFileSync(join(result, "app.js"), "utf8")).toBe("js");
		expect(readFileSync(join(result, "AUTHORING.md"), "utf8")).toBe("Authoring guide");
		expect(readFileSync(join(result, "dev3-icon.png"), "utf8")).toBe("png");
	});

	it("restores managed files without deleting unrelated task-local files", () => {
		const root = tempDir("dev3-artifact-refresh-");
		const sourceDir = join(root, "bundle");
		const taskContainerDir = join(root, "task-container");
		mkdirSync(sourceDir, { recursive: true });
		for (const [name, body] of [
			["index.html", "fresh"],
			["report.js", "report"],
			["app.css", "css"],
			["app.js", "js"],
			["AUTHORING.md", "guide"],
			["REFERENCE.md", "reference"],
			["dev3-icon.png", "png"],
		]) {
			writeFileSync(join(sourceDir, name), body);
		}
		const target = ensureArtifactTemplate(project("/repo"), task(), { sourceDir, taskContainerDir });
		writeFileSync(join(target, "index.html"), "damaged");
		writeFileSync(join(target, "keep-me.txt"), "user file");

		ensureArtifactTemplate(project("/repo"), task(), { sourceDir, taskContainerDir });

		expect(readFileSync(join(target, "index.html"), "utf8")).toBe("fresh");
		expect(readFileSync(join(target, "keep-me.txt"), "utf8")).toBe("user file");
	});

	it("uses the dev3-owned operation task container for virtual projects", () => {
		const virtualProject = project("/tmp/dev3/ops/release-ops", "virtual");
		expect(artifactTemplateDir(virtualProject, task())).toBe(
			"/tmp/dev3/ops/release-ops/12345678/artifact-template-v1",
		);
	});

	it("exports the task-local starter path for launched agents", () => {
		const root = tempDir("dev3-artifact-env-");
		const worktreePath = join(root, "task-container", "worktree");

		const env = ensureArtifactTemplateEnv(project("/repo"), task(), worktreePath);

		expect(env).toEqual({
			DEV3_ARTIFACT_TEMPLATE_DIR: join(root, "task-container", `artifact-template-v${ARTIFACT_TEMPLATE_VERSION}`),
		});
		expect(readFileSync(join(env.DEV3_ARTIFACT_TEMPLATE_DIR, "AUTHORING.md"), "utf8")).toContain(
			"DEV3_ARTIFACT_TEMPLATE_DIR",
		);
	});

	it("ensureArtifactTemplateEnv degrades to an empty env instead of throwing when provisioning fails", () => {
		// A missing/broken artifact starter must never block launching a task — the
		// starter is only needed when the agent builds a dev3 HTML artifact. Force a
		// provisioning failure (worktree nested under a regular file → mkdir ENOTDIR)
		// and assert the launch env comes back empty rather than throwing. Regression
		// for the "Bundled dev3 artifact template not found" launch blocker on brew.
		const root = tempDir("dev3-artifact-degrade-");
		const filePath = join(root, "not-a-dir");
		writeFileSync(filePath, "i am a file");
		const worktreePath = join(filePath, "container", "worktree");

		expect(() => ensureArtifactTemplateEnv(project("/repo"), task(), worktreePath)).not.toThrow();
		expect(ensureArtifactTemplateEnv(project("/repo"), task(), worktreePath)).toEqual({});
	});

	it("resolves the project override, then the global setting, then the dev3 template", () => {
		expect(resolveArtifactTemplate({}, null)).toEqual({ mode: "on" });
		expect(resolveArtifactTemplate({}, { artifactTemplate: "off" })).toEqual({ mode: "off" });
		expect(resolveArtifactTemplate({ artifactTemplate: "on" }, { artifactTemplate: "off" })).toEqual({ mode: "on" });
		// A custom project without its own folder uses the global one; blank = the default.
		expect(resolveArtifactTemplate({ artifactTemplate: "custom" }, { artifactTemplatePath: "/g" })).toEqual({ mode: "custom", path: "/g" });
		expect(resolveArtifactTemplate({ artifactTemplate: "custom", artifactTemplatePath: "/p" }, { artifactTemplatePath: "/g" })).toEqual({ mode: "custom", path: "/p" });
		expect(resolveArtifactTemplate({}, { artifactTemplate: "custom", artifactTemplatePath: " " })).toEqual({ mode: "custom", path: undefined });
		// A project folder only counts while the project itself picks My template.
		expect(resolveArtifactTemplate({ artifactTemplatePath: "/p" }, { artifactTemplate: "custom", artifactTemplatePath: "/g" })).toEqual({ mode: "custom", path: "/g" });
	});

	it("seeds an empty folder with the dev3 template and never touches one with files", () => {
		const empty = join(tempDir("dev3-custom-seed-"), "mine");
		expect(seedCustomArtifactTemplate(empty)).toEqual({ dir: empty, seeded: true });
		for (const file of ARTIFACT_TEMPLATE_FILES) expect(existsSync(join(empty, file))).toBe(true);
		expect(readFileSync(join(empty, "CUSTOMIZE.md"), "utf8")).toContain("AUTHORING.md");

		writeFileSync(join(empty, "index.html"), "<p>mine</p>");
		expect(seedCustomArtifactTemplate(empty).seeded).toBe(false);
		expect(readFileSync(join(empty, "index.html"), "utf8")).toBe("<p>mine</p>");
	});

	it("gives a custom task a private copy of the user's folder, minus dotfiles and the human note", () => {
		const root = tempDir("dev3-custom-copy-");
		const mine = join(root, "my-template");
		mkdirSync(join(mine, ".git"), { recursive: true });
		mkdirSync(join(mine, "assets"), { recursive: true });
		writeFileSync(join(mine, "index.html"), "<p>mine</p>");
		writeFileSync(join(mine, "AUTHORING.md"), "my rules");
		writeFileSync(join(mine, "assets", "logo.png"), "png");
		writeFileSync(join(mine, "CUSTOMIZE.md"), "for humans");
		const worktreePath = join(root, "task-container", "worktree");

		const starter = provisionArtifactStarter({ ...project("/repo"), artifactTemplate: "custom", artifactTemplatePath: mine }, task(), { worktreePath, settings: null });

		expect(starter.mode).toBe("custom");
		expect(starter.dir).toBe(join(root, "task-container", "artifact-template-custom"));
		expect(readdirSync(starter.dir).sort()).toEqual(["AUTHORING.md", "assets", "index.html"]);
		expect(readFileSync(join(starter.dir, "assets", "logo.png"), "utf8")).toBe("png");

		// A re-provision replaces the copy, so a file removed from the folder disappears.
		rmSync(join(mine, "assets"), { recursive: true });
		provisionArtifactStarter({ ...project("/repo"), artifactTemplate: "custom", artifactTemplatePath: mine }, task(), { worktreePath, settings: null });
		expect(existsSync(join(starter.dir, "assets"))).toBe(false);
	});

	it("falls back to the dev3 template when the configured folder is missing, without creating it", () => {
		const root = tempDir("dev3-custom-missing-");
		const missing = join(root, "typo");
		const worktreePath = join(root, "task-container", "worktree");
		const starter = provisionArtifactStarter({ ...project("/repo"), artifactTemplate: "custom", artifactTemplatePath: missing }, task(), { worktreePath, settings: null });
		expect(starter.mode).toBe("on");
		expect(existsSync(join(starter.dir, "AUTHORING.md"))).toBe(true);
		expect(existsSync(missing)).toBe(false);
	});

	it("names the mode in the launch env only when it is not the dev3 template, and provisions the starter even when off", () => {
		const root = tempDir("dev3-custom-env-");
		const mine = join(root, "mine");
		mkdirSync(mine);
		writeFileSync(join(mine, "index.html"), "<p>mine</p>");
		const worktreePath = join(root, "task-container", "worktree");
		const env = ensureArtifactTemplateEnv({ ...project("/repo"), artifactTemplate: "custom", artifactTemplatePath: mine }, task(), worktreePath);
		expect(env.DEV3_ARTIFACT_TEMPLATE).toBe("custom");
		expect(readFileSync(join(env.DEV3_ARTIFACT_TEMPLATE_DIR, "index.html"), "utf8")).toBe("<p>mine</p>");
		expect(ensureArtifactTemplateEnv({ ...project("/repo"), artifactTemplate: "on" }, task(), worktreePath)).not.toHaveProperty("DEV3_ARTIFACT_TEMPLATE");
		// Off still provisions the starter, so one artifact can ask for it.
		const off = ensureArtifactTemplateEnv({ ...project("/repo"), artifactTemplate: "off" }, task(), worktreePath);
		expect(off.DEV3_ARTIFACT_TEMPLATE).toBe("off");
		expect(existsSync(join(off.DEV3_ARTIFACT_TEMPLATE_DIR, "AUTHORING.md"))).toBe(true);
	});

	it("tells a launch only that dev3 artifacts are off, and still gives the dev3 starter to `dev3 artifact-template`", () => {
		const worktreePath = join(tempDir("dev3-artifacts-disabled-"), "task-container", "worktree");
		const off = { ...project("/repo"), artifactTemplate: "disabled" as const };
		expect(ensureArtifactTemplateEnv(off, task(), worktreePath)).toEqual({ DEV3_ARTIFACTS: "off" });
		expect(existsSync(join(worktreePath, ".."))).toBe(false);
		const starter = provisionArtifactStarter(off, task(), { worktreePath, settings: null });
		expect(existsSync(join(starter.dir, "AUTHORING.md"))).toBe(true);
	});

	it("fails loudly when the bundled starter is incomplete", () => {
		const root = tempDir("dev3-artifact-missing-");
		const sourceDir = join(root, "bundle");
		const taskContainerDir = join(root, "task-container");
		mkdirSync(sourceDir, { recursive: true });
		writeFileSync(join(sourceDir, "index.html"), "<html>starter</html>");
		writeFileSync(join(sourceDir, "report.js"), "report");
		writeFileSync(join(sourceDir, "app.css"), "css");
		writeFileSync(join(sourceDir, "app.js"), "js");
		writeFileSync(join(sourceDir, "AUTHORING.md"), "Authoring guide");
		writeFileSync(join(sourceDir, "REFERENCE.md"), "Reference");

		expect(() => ensureArtifactTemplate(project("/repo"), task(), { sourceDir, taskContainerDir })).toThrow(
			/Bundled dev3 artifact template is missing dev3-icon\.png/,
		);
	});
});

describe("bundled artifact starter contract", () => {
	const sourceDir = resolve(import.meta.dirname, "../../assets/artifact-template");
	const htmlPath = join(sourceDir, "index.html");
	const cssPath = join(sourceDir, "app.css");
	const appPath = join(sourceDir, "app.js");
	const reportPath = join(sourceDir, "report.js");
	const guide = readFileSync(join(sourceDir, "AUTHORING.md"), "utf8");
	const reference = readFileSync(join(sourceDir, "REFERENCE.md"), "utf8");
	// The card plus the depth behind it: what an author can reach without opening the shell.
	const docs = guide + reference;

	it("keeps the provisioned file inventory and model-facing guide synchronized", () => {
		expect(readdirSync(sourceDir).sort()).toEqual([...ARTIFACT_TEMPLATE_FILES].sort());
		for (const file of ARTIFACT_TEMPLATE_FILES) expect(docs).toContain(`\`${file}\``);
		expect(guide).toContain('cp -R "$DEV3_ARTIFACT_TEMPLATE_DIR" ./dev3-artifact-report');
		expect(guide).toContain("do not list or explore the directory before starting");
		expect(guide).toContain("For most reports, edit only `index.html` and `report.js`");
		expect(guide).toContain("Do not read or edit `app.css` or `app.js`");
		expect(guide).toContain("--assets");
		expect(docs).not.toContain("--images");
	});

	it("publishes ordinary reports without a browser pass and names the exceptions", () => {
		expect(guide).toContain("## Before you publish — no browser pass by default");
		expect(guide).toContain("is **not** part of making or revising an ordinary report");
		expect(guide).toContain("`node --check report.js`");
		expect(guide).toContain("First publish of a large report");
		expect(guide).toContain("Being new is not a trigger for a small report");
		expect(reference).not.toContain("Check print preview in both Light and Dark after changing layout");
	});

	it("keeps report authoring separate from the stable visual shell", () => {
		const html = readFileSync(htmlPath, "utf8");
		const css = readFileSync(cssPath, "utf8");
		const app = readFileSync(appPath, "utf8");
		const report = readFileSync(reportPath, "utf8");

		expect(html).toContain('<link rel="stylesheet" href="app.css"');
		expect(html).toContain('<script src="app.js" data-dev3-artifact-shell></script>');
		expect(html).toContain('<script src="report.js"></script>');
		expect(html.indexOf('src="app.js"')).toBeLessThan(html.indexOf('src="report.js"'));
		expect(css).toContain("--dev3-surface-base");
		expect(app).toContain("function dev3Chart");
		expect(app).toContain("window.dev3Artifact");
		expect(app).not.toContain("report.velocity");
		expect(app).not.toContain("scenarioRadar");
		expect(report).toContain("const report =");
		expect(report).toContain("scenarioRadar");
		expect(guide).toContain("For most reports, edit only `index.html` and `report.js`");
		expect(guide).toContain("Do not read or edit `app.css` or `app.js`");
		expect(statSync(htmlPath).size).toBeLessThan(15_000);
		expect(statSync(reportPath).size).toBeLessThan(15_000);
	});

	it("ships the branded responsive interactive starter and authoring guide", () => {
		expect(existsSync(htmlPath)).toBe(true);
		const html = readFileSync(htmlPath, "utf8");
		const css = readFileSync(cssPath, "utf8");
		const app = readFileSync(appPath, "utf8");

		expect(html).toContain('data-dev3-artifact-template="v1"');
		expect(html).toContain('data-theme="light"');
		expect(html).toContain("DEV3 ARTIFACT · OPERATIONS");
		expect(html).toContain("Built with dev3 Artifacts");
		expect(html).toContain('src="dev3-icon.png"');
		expect(html).toContain("◐ Auto");
		expect(app).toContain("☀ Light");
		expect(app).toContain("☾ Dark");
		expect(html).toContain('class="section-nav print-hidden"');
		expect(html).toContain('href="#charts"');
		expect(app).toContain("function initializeNavigation");
		expect(app).toContain('setAttribute("aria-current", "location")');
		expect(css).toContain("prefers-color-scheme");
		expect(app).toContain("dev3-artifact-theme");
		expect(css).toContain("@media (max-width: 560px)");
		expect(html).toContain("<form");
		expect(html).toContain("data-ui-select");
		expect(html).toContain("data-ui-slider");
		expect(html).toContain('type="radio"');
		expect(app).toContain("function enhanceControls");
		expect(app).toContain("window.Choices");
		expect(app).toContain("window.noUiSlider");
		expect(html).toContain('id="velocityChart"');
		expect(html).toContain('id="pipelinePie"');
		expect(html).toContain('id="capabilityRadar"');
		expect(html).toContain('id="galleryChart"');
		const report = readFileSync(reportPath, "utf8");
		for (const type of ["heatmap", "sankey", "sunburst", "gauge"]) expect(report).toContain(`${type}:`);
		expect(html).toContain("data-sort");
		expect(guide).toContain("DEV3_ARTIFACT_TEMPLATE_DIR");
		expect(guide).toContain("dev3 show-artifact");
		expect(docs).toContain("Print and PDF");
		expect(docs).toContain("Apache ECharts");
		expect(docs).toContain("window.dev3Artifact.asset()");
		expect(docs).toContain("`.chart()`");
		expect(docs).toContain("Dense evidence tables");
		expect(docs).toContain("`evidence-data.js`");
		expect(css).toContain(".evidence-table-scroll");
		expect(css).toContain(".evidence-table .sig");
		expect(css).toContain(".evidence-table tr.regime td");
	});

	// Each of these was described in prose and cost an author a debug loop, because
	// the wrong form fails without an error: an unwrapped token renders nothing, an
	// id string throws from minified ECharts, a runtime src resolves to nothing in
	// the sandbox. Prose is not enough — the guide has to show the call.
	it("shows the exact call for every form that fails silently when written wrong", () => {
		const app = readFileSync(appPath, "utf8");

		expect(docs).toContain("background: rgb(var(--dev3-surface-raised));");
		expect(docs).toContain("rgb(var(--dev3-accent) / .18)");
		expect(docs).toContain("box-shadow: 0 8px 24px rgb(var(--dev3-shadow) / .35);");
		expect(docs).toContain('dev3Artifact.chart(document.getElementById("velocityChart"), () => ({');
		expect(docs).toContain("velocity.update();");
		expect(docs).toContain("velocity.remount();");
		expect(docs).toContain('dev3Artifact.asset("shots/run-42.png")');

		// The shell has to back every form the guide promises.
		expect(app).toContain("asset: assetUrl");
		expect(app).toContain("needs an element, not an id");
		expect(app).toContain("takes no arguments");
	});

	// A control only looked right when the author remembered a `.field` wrapper or
	// a `data-ui-*` attribute, so a hand-written panel shipped a raw UA textarea
	// and a native select next to the styled form above it.
	it("skins every standard control on the element itself, not only inside .field", () => {
		const css = readFileSync(cssPath, "utf8");
		const html = readFileSync(htmlPath, "utf8");

		// The shell hangs off the elements; `.field` is left with the width only.
		expect(css).toContain("input:where(:not(.choices__input)), textarea, select {");
		// The width is `.field`'s only remaining job, and a glyph or a submit
		// button must never take it.
		expect(css).toContain(
			'.field input:where(:not([type="checkbox"], [type="radio"], [type="submit"], [type="reset"], [type="button"])), .field select, .field textarea { width: 100%; }',
		);
		// A textarea was the one control with no rule at all, down to its font.
		expect(css).toContain("button, input, select, textarea { font: inherit; }");
		expect(css).toMatch(/textarea \{[^}]*field-sizing: content;/);
		expect(css).toMatch(/textarea \{[^}]*resize: vertical;/);
		// A plain <select> draws its own caret, so it needs no `data-ui-select` to
		// stop being native chrome — and the caret is a token, not a data URI.
		expect(css).toMatch(/select \{[^}]*appearance: none;/);
		expect(css).toContain("linear-gradient(135deg, rgb(var(--dev3-text-muted)) 50%, transparent 50%)");
		// A shorthand `background` next to the caret would silently wipe it.
		expect(css).toContain(".table-tools input, .table-tools select {");
		expect(css).toMatch(/\.table-tools input, \.table-tools select \{[^}]*background-color: rgb\(var\(--dev3-surface-base\)\);/);
		// Glyphs, not `.check` rows: a checkbox in prose or a table cell matches.
		expect(css).toContain('input:where([type="checkbox"], [type="radio"]) {');
		expect(css).toContain('input[type="checkbox"]:indeterminate');
		for (const rule of [
			"::placeholder",
			":user-invalid",
			'input[type="file"]::file-selector-button',
			'input[type="color"]::-webkit-color-swatch',
			'input[type="search"]',
			"select[multiple]",
			"textarea:read-only",
		]) {
			expect(css).toContain(rule);
		}
		// The demo carries the control the reports were getting wrong.
		expect(html).toContain('<textarea id="scenarioNotes"');
		expect(docs).toContain("| Any other input |");
	});

	it("scales the whole report from one root text size, including chart labels", () => {
		const html = readFileSync(htmlPath, "utf8");
		const css = readFileSync(cssPath, "utf8");
		const app = readFileSync(appPath, "utf8");

		expect(html).toContain('class="segmented text-size"');
		expect(html).toContain('data-font-step="-1"');
		expect(html).toContain('id="fontScaleValue"');
		expect(html).toContain('data-font-step="1"');
		expect(css).toContain("--dev3-font-scale: var(--dev3-font-scale-user, 1)");
		expect(css).toContain("font-size: calc(100% * var(--dev3-font-scale))");
		// Choices sizes its own chips and search field from these variables.
		expect(css).toContain("--choices-font-size-md: .875rem");
		// A px font size anywhere in the shell would be a block that refuses to scale.
		expect(css.match(/font(-size)?: *[0-9.]+px/g)).toBeNull();
		// On screen nothing drops under 11px at 100%; only the print sheet may.
		const screenCss = css.slice(0, css.indexOf("@media print"));
		const tooSmall = [...screenCss.matchAll(/font(?:-size)?: *([0-9.]+)rem/g)].filter((m) => Number(m[1]) < 0.6875);
		expect(tooSmall.map((m) => m[0])).toEqual([]);
		expect(app).toContain("FONT_SCALE_STEPS");
		expect(app).toContain("function scaleOptionFonts");
		expect(app).toContain("dev3-artifact-font-scale");
		expect(docs).toContain("## Text size");
		expect(docs).toContain("dev3Artifact.scaleFont(px)");
	});

	it("loads versioned cdnjs primitives without brittle integrity hashes", () => {
		const html = readFileSync(htmlPath, "utf8");
		const app = readFileSync(appPath, "utf8");

		expect(html).toContain('data-dev3-vendor="echarts@6.1.0"');
		expect(html).toContain('src="https://cdnjs.cloudflare.com/ajax/libs/echarts/6.1.0/echarts.min.js"');
		expect(app).toContain("function dev3Chart");
		expect(app).toContain('renderer: "svg"');
		expect(app).toContain('registerTheme("dev3"');
		expect(app).toContain("aria: { enabled: true");
		expect(app).toContain("prefers-reduced-motion");
		// Offline degradation: charts show a notice instead of throwing.
		expect(app).toContain("chart-unavailable");

		expect(html).toContain('data-dev3-vendor="choices.js@11.2.3"');
		expect(html).toContain('href="https://cdnjs.cloudflare.com/ajax/libs/choices.js/11.2.3/choices.min.css"');
		expect(html).toContain('src="https://cdnjs.cloudflare.com/ajax/libs/choices.js/11.2.3/choices.min.js"');
		expect(html).toContain('data-dev3-vendor="nouislider@15.8.1"');
		expect(html).toContain('href="https://cdnjs.cloudflare.com/ajax/libs/noUiSlider/15.8.1/nouislider.min.css"');
		expect(html).toContain('src="https://cdnjs.cloudflare.com/ajax/libs/noUiSlider/15.8.1/nouislider.min.js"');
		expect(html).not.toContain("integrity=");
		expect(html).not.toContain("crossorigin=");
	});

	it("uses the full width of a wide monitor, keeps a prose measure, and gives an unsized dashboard panel the whole row", () => {
		const css = readFileSync(cssPath, "utf8");

		expect(css).toContain("width: min(100%, clamp(1180px, 88vw, 1840px))");
		expect(css).toContain(".prose { max-width: 68ch; font-size: 1rem; line-height: 1.6; }");
		expect(css).toContain(".kpis { grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr)); }");
		expect(css).toContain("@media (min-width: 1500px)");
		expect(docs).toContain("`.prose`");
		// An unsized dashboard panel takes the whole row, not a 1/12 sliver; span 12 would overflow the narrow and print grids, which have fewer columns.
		expect(css).toContain(".dashboard-grid > * { min-width: 0; grid-column: 1 / -1; }");
		expect(css).not.toContain(".dashboard-grid > * { min-width: 0; grid-column: span 12; }");
		// The opt-in widths only exist where the 12 columns do.
		const spanBlock = css.match(/@media \(min-width: 901px\) \{([\s\S]*?)\n {4}\}/)?.[1] || "";
		for (const span of [3, 4, 5, 6, 7, 8, 9]) {
			expect(spanBlock).toContain(`.dashboard-grid > .span-${span} { grid-column: span ${span}; }`);
		}
		expect(docs).toContain("`.dashboard-grid` is a 12-column grid");
		expect(docs).toContain("`span-3` … `span-9`");
	});

	it("gives every table zebra rows, row hover, column rules, a pinned header, shell sorting and typographic markers", () => {
		const css = readFileSync(cssPath, "utf8");
		const app = readFileSync(appPath, "utf8");

		expect(css).toContain("th:not(:last-child), td:not(:last-child) { border-inline-end:");
		expect(css).toContain("tbody tr:nth-child(even) { --dev3-row-tint:");
		expect(css).toContain("tbody tr:hover { --dev3-row-tint:");
		expect(css).toContain("top: var(--dev3-table-head-top, 0px)");
		// hidden would turn the card into a scrollport and unpin the header.
		expect(css).toContain(".table-card { --dev3-table-edge: 18px; padding: 0; overflow: clip; }");
		// Only the table runs edge to edge; prose beside it keeps the panel inset.
		expect(css).toContain(".table-card > :not(table, :has(> table), .section-head) { margin-inline: var(--dev3-table-edge); }");
		// A stacked cell must outrank the class-level column rule and ledger padding.
		expect(css).toContain("tbody :is(th, td):nth-child(n) { display: block; padding: 4px 0; border: 0;");
		expect(css).toContain('th[aria-sort="descending"]::after');
		expect(app).toContain("function trackStickyOffset");
		expect(app).toContain("--dev3-table-head-top");
		expect(app).toContain("function initializeSortIndicators");
		expect(app).toContain('setAttribute("aria-sort", next)');
		expect(docs).toContain("## Tables");
		// The shell sorts a data-sortable table's rows, so a static report needs no JavaScript.
		expect(app).toContain("function sortRowsInPlace");
		expect(app).toContain('table?.hasAttribute("data-sortable")');
		expect(app).toContain("cell.dataset.sort ?? cell.textContent.trim()");
		expect(docs).toContain("`<table data-sortable>`");
		// Dense-table significance markers stay typographic.
		const significanceRule = css.match(/\.evidence-table \.sig\s*\{([^}]*)\}/)?.[1] || "";
		expect(significanceRule).toContain("font-weight: 700");
		expect(significanceRule).not.toContain("background:");
		expect(significanceRule).not.toContain("box-shadow:");
	});

	it("keeps media, controls, code and long text inside their panel, and stacked widgets from overlapping", () => {
		const css = readFileSync(cssPath, "utf8");
		const body = css.match(/\n {4}body \{([^}]*)\}/)?.[1] || "";

		expect(css).toContain("img, video, canvas { max-width: 100%; height: auto; }");
		expect(css).toContain("svg, input, textarea, select { max-width: 100%; }");
		expect(css).toContain("pre { max-width: 100%; overflow-x: auto; }");
		// `break-word` would not shrink a flex child's min-content, so a URL in a
		// `.section-head` title would still push its pill out of the card.
		expect(body).toContain("overflow-wrap: anywhere;");
		// A pill never wraps, so it is cut to an ellipsis — which needs a block box.
		const pill = css.match(/\n {4}\.pill \{([^}]*)\}/)?.[1] || "";
		expect(pill).toContain("display: inline-block; max-width: 100%; overflow: hidden; text-overflow: ellipsis;");
		expect(readFileSync(appPath, "utf8")).toContain("pill.title = pill.textContent.trim();");

		// Stacked card widgets and slider pip labels never overlap.
		const widgets = "form, .controls, .option-group, .grid, .stack, .field, .check, .switch, .segmented, .choices, .form-actions, .chart-host, table, input, textarea, select";
		expect(css).toContain(`.card > :is(${widgets}) + *, .card > * + :is(${widgets}) { margin-top: 14px; }`);
		expect(css).toContain(".ui-range-control:has(.noUi-pips) { margin-bottom: 2.1em; }");
		// A crowded group wraps whole buttons instead of breaking words mid-letter.
		expect(css.match(/\n {4}\.segmented \{([^}]*)\}/)?.[1]).toContain("flex-wrap: wrap;");
		expect(css).toContain(".segmented button { flex: 1 1 auto; padding: 6px 9px; border: 0; background: transparent; overflow-wrap: normal; }");
		expect(css.match(/\n {4}\.field output \{([^}]*)\}/)?.[1]).toContain("white-space: nowrap;");
		// A stacked cell never asks for more than the phone has at enlarged text.
		expect(css).toContain("minmax(min(13rem, 100%), 1fr)");
		expect(css).toContain(".section-anchor { scroll-margin-top: max(4.25rem, 60px); }");
	});

	it("stacks a table into labelled lines instead of scrolling it sideways", () => {
		const css = readFileSync(cssPath, "utf8");
		const app = readFileSync(appPath, "utf8");
		const stackedBlock = css.slice(css.indexOf("@container dev3-table"));
		const printBlock = css.slice(css.indexOf("@media print"));

		// No table may reintroduce a horizontal scroller or an unwrappable cell.
		// `.section-nav` and `pre` are the only sanctioned inline scrollers, and neither
		// is a table: code keeps its line shape, every table stacks instead.
		const scrollers = css.match(/[^\n]*overflow-x:\s*auto[^\n]*/g) || [];
		expect(scrollers).toEqual(["    pre { max-width: 100%; overflow-x: auto; }", "      overflow-x: auto;"]);
		expect(css.slice(0, css.lastIndexOf("overflow-x: auto"))).toMatch(/\.section-nav\s*\{[^}]*$/);
		expect(css).not.toMatch(/width:\s*max-content/);
		// A cell must be able to wrap, or the table grows past its container.
		const evidenceCells = css.match(/\.evidence-table th, \.evidence-table td \{([^}]*)\}/)?.[1] || "";
		expect(evidenceCells).not.toContain("nowrap");
		expect(css).toContain("overflow-wrap: break-word");
		// The table measures its own box, so one in a narrow panel stacks too — and
		// the box is whatever holds the table, or a plain <table> in a plain card
		// has no container at all and the query below silently never matches.
		expect(css).toContain(
			":not(html, body):has(> table), .table-card, .evidence-table-scroll { container: dev3-table / inline-size; }",
		);
		expect(stackedBlock).toContain("thead { display: none; }");
		expect(stackedBlock).toContain("content: attr(data-dev3-label)");
		// Paper is narrow enough to match the query, so print drops the container.
		expect(printBlock).toContain(
			":not(html, body):has(> table), .table-card, .evidence-table-scroll { container: normal; }",
		);
		// Labels come from the shell, so a plain <table> needs no new markup.
		expect(app).toContain("function labelTableCells");
		expect(app).toContain('cell.setAttribute("data-dev3-label", label)');
		// A report writes the whole table into a host div in one go, so the target
		// of that mutation is the div — the added subtree has to be inspected too.
		expect(app).toContain("function recordTouchesTable");
		expect(app).toContain('node.matches("table") || node.querySelector("table")');
		expect(docs).toContain("No table scrolls sideways");
	});

	it("uses native chart drawing motion and safe dropdown state precedence", () => {
		const app = readFileSync(appPath, "utf8");
		const css = readFileSync(cssPath, "utf8");
		const report = readFileSync(reportPath, "utf8");
		const periodHandler = report.match(/document\.getElementById\("periods"\)[\s\S]*?\n  \}\);/)?.[0] || "";

		expect(app).not.toContain("function revealChart");
		expect(app).not.toContain("is-revealing");
		expect(css).not.toContain("chart-curtain");
		expect(periodHandler).toContain("velocityChart.remount()");
		expect(css).toContain(".choices__item--choice.is-selected");
		expect(css).toContain(".choices__item--selectable.is-highlighted");
	});

	it("opens every menu and dropdown in the browser top layer instead of stacking guesses", () => {
		const html = readFileSync(htmlPath, "utf8");
		const css = readFileSync(cssPath, "utf8");
		const app = readFileSync(appPath, "utf8");
		const printBlock = css.slice(css.indexOf("@media print"));

		// A hand-rolled absolute panel is clipped by the card around it, so the
		// shell promotes overlays instead of ordering them.
		expect(app).toContain("showPopover");
		expect(app).toContain("hidePopover");
		expect(app).toContain('setAttribute("popover", "manual")');
		expect(app).toContain("function placeOverlay");
		expect(app).toContain("function initializePopovers");
		// The Choices list is anchored to its field, so it needs the same lift.
		expect(app).toContain('select.addEventListener("showDropdown"');
		expect(app).toContain('select.addEventListener("hideDropdown"');
		// Placement, dismissal, and focus belong to the shell, not to report code.
		expect(app).toContain('dataset.placement = flip ? "top" : "bottom"');
		expect(app).toContain('if (event.key !== "Escape") return');
		expect(app).toContain("scheduleReposition");
		expect(app).toContain("popover: popoverApi");

		// Anything that competes across panels goes through the scale; the single
		// digits left are a table ordering its own pinned cells.
		for (const token of ["--dev3-z-nav", "--dev3-z-overlay", "--dev3-z-toast"]) expect(css).toContain(token);
		expect(css).toContain("z-index: var(--dev3-z-nav)");
		expect(css).toContain("z-index: var(--dev3-z-overlay)");
		expect(css).toContain("z-index: var(--dev3-z-toast)");
		expect(css).not.toMatch(/z-index:\s*\d{2}/);
		expect(css).toContain(".popover:not([data-open]) { display: none; }");
		expect(printBlock).toContain(".popover, [popover] { display: none !important; }");

		// The starter demonstrates the pattern where it used to break: inside a card.
		expect(html).toContain('data-popover-trigger="runsMenu"');
		expect(html).toContain('<div class="popover" id="runsMenu">');
		expect(docs).toContain("Never hand-roll `position: absolute` + `z-index`");
		expect(docs).toContain("dev3Artifact.popover(panel, triggerElement)");
	});

	it("keeps the selected theme and report structure in print output", () => {
		const css = readFileSync(cssPath, "utf8");
		const app = readFileSync(appPath, "utf8");

		expect(css).toContain("@media print");
		expect(css).toContain("-webkit-print-color-adjust: exact");
		expect(css).toContain("print-color-adjust: exact");
		expect(css).toContain("background: rgb(var(--dev3-surface-base)) !important");
		expect(css).toContain(".scenario-panel, .table-tools, .toast, .print-hidden { display: none !important; }");
		expect(css).toContain("break-inside: avoid");
		expect(css).toContain("thead { display: table-header-group; }");
		expect(css).toContain(".dashboard-grid > * { min-width: 0; grid-column: 1 / -1; }");
		expect(css).toContain("var(--dev3-print-chart-height, 9.6875rem)");
		expect(app).toContain('document.querySelectorAll("details:not([open])")');
		expect(app).toContain("element.getBoundingClientRect()");
	});

	it("defines the complete dev3 semantic token contract and stays lean beyond the pinned CDN primitives", () => {
		const html = readFileSync(htmlPath, "utf8");
		const css = readFileSync(cssPath, "utf8");
		// The viewer allows network access, but every STARTER remote reference
		// must be one of the pinned cdnjs shell primitives.
		const withoutVendorTags = html
			.replace(/<script data-dev3-vendor=[^>]*><\/script>/g, "")
			.replace(/<link data-dev3-vendor=[^>]*>/g, "");
		expect(withoutVendorTags.length).toBeLessThan(html.length);
		for (const token of [
			"--dev3-surface-base",
			"--dev3-surface-raised",
			"--dev3-surface-elevated",
			"--dev3-text-primary",
			"--dev3-text-secondary",
			"--dev3-text-muted",
			"--dev3-border",
			"--dev3-accent",
			"--dev3-success",
			"--dev3-warning",
			"--dev3-danger",
			"--dev3-on-accent",
			"--dev3-shadow",
		]) {
			expect(css).toContain(token);
		}
		expect(withoutVendorTags).not.toMatch(/https?:\/\/(?!cdnjs\.cloudflare\.com)/);
		// mentions of the CDN host outside the tag (comments) are fine; loads are not
		expect(withoutVendorTags).not.toMatch(/\b(?:href|src)\s*=\s*["']https?:/);
	});

	// The agent reads the card before writing a single line of report, so the card
	// is the token budget: the depth lives in REFERENCE.md and the card points at it.
	it("keeps the card small and points at the reference for depth", () => {
		expect(statSync(join(sourceDir, "AUTHORING.md")).size).toBeLessThan(8_000);
		expect(guide).toContain('dev3 show-artifact ./dev3-artifact-report --title "Report title"');
		expect(guide).toContain("## When the report needs more — `REFERENCE.md`");
		for (const section of [
			"## Panels, spacing, and padding",
			"## Color tokens",
			"## Text size",
			"## Publishing and assets",
			"## Network access and external libraries",
			"## Charts (Apache ECharts from cdnjs)",
			"## Navigation and form controls",
			"## Menus, dropdowns, and anything that opens over the report",
			"## Tables",
			"### Dense evidence tables",
			"## Print and PDF",
			"## Asking the user something (`window.dev3.sendToAgent`)",
			"## Contracts to preserve",
		]) {
			expect(reference).toContain(section);
		}
	});

	it("keeps each starter file small enough for targeted agent reads", () => {
		// Guards against re-inlining the chart library: a ~1 MB single-line blob
		// makes artifact HTML unreadable for agents (the reason we load from CDN).
		expect(statSync(htmlPath).size).toBeLessThan(120_000);
		expect(statSync(htmlPath).size).toBeLessThan(MAX_SHARED_ARTIFACT_HTML_BYTES);
		// The shell stylesheet and script are not part of the authoring surface, so
		// their budgets only have to stay far below an inlined library — these are
		// ~25x under one, and both sat at 98%+ of the previous caps before the
		// responsive-table work, which left no room for any real change. The CSS
		// cap moved again for the gold/viz palette and the tone classes, and once
		// more for the full standard-control set (textarea, plain select caret,
		// file, color, invalid and disabled states), and again for the overlap fixes
		// (card widget spacing, wrapping segmented groups, slider pip room). The
		// script cap moved for the shared UI kit's overlay module (H7), which the app imports too,
		// and again for its scroll handling (it sat 7 bytes under), and the style cap for the kit's anchor button and ink/fill tokens.
		expect(statSync(cssPath).size).toBeLessThan(56_000);
		expect(statSync(appPath).size).toBeLessThan(37_000);
		expect(statSync(reportPath).size).toBeLessThan(15_000);
	});
});
