import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "vite";
import { buildKitCss } from "./kit-css";

/** The app imports the kit by this id only, so without the plugin the build fails instead of serving the raw starter. */
export const KIT_CSS_ID = "virtual:dev3-ui-kit.css";
const RESOLVED_KIT_CSS_ID = `\0${KIT_CSS_ID}`;
export const STARTER_APP_CSS = resolve(import.meta.dirname, "../../assets/artifact-template/app.css");

/** Serves the artifact starter's marked control regions of app.css, scoped to `.dev3-ui`. */
export function dev3UiKitCss(): Plugin {
	return {
		name: "dev3-ui-kit-css",
		resolveId(id) {
			return id === KIT_CSS_ID ? RESOLVED_KIT_CSS_ID : null;
		},
		load(id) {
			if (id !== RESOLVED_KIT_CSS_ID) return null;
			this.addWatchFile(STARTER_APP_CSS);
			return buildKitCss(readFileSync(STARTER_APP_CSS, "utf8"));
		},
	};
}
