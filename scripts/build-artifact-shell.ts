/** Writes the UI kit's overlay module into the artifact starter's app.js (see src/shared/ui-kit/artifact-shell.ts). */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { withInlinedOverlay } from "../src/shared/ui-kit/artifact-shell";

const root = resolve(import.meta.dir, "..");
const appPath = resolve(root, "src/assets/artifact-template/app.js");
const current = readFileSync(appPath, "utf8");
const next = withInlinedOverlay(current, readFileSync(resolve(root, "src/shared/ui-kit/overlay.js"), "utf8"));
if (next === current) console.log("app.js overlay region is current");
else {
	writeFileSync(appPath, next);
	console.log("app.js overlay region rewritten");
}
