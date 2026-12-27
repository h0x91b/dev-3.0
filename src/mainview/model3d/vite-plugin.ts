import type { Plugin } from "vite";

/**
 * three.js finds its Draco and Basis decoders beside its own file. The model worker runs from a blob, where that
 * address is invalid and throws on load, and the page hands it the decoders anyway (`load-model.ts`).
 */
export function modelWorkerPlugin(): Plugin {
	return {
		name: "dev3-model-worker",
		transform(code, id) {
			if (!/three\/examples\/jsm\/loaders\/(?:DRACO|KTX2)Loader\.js/.test(id.replaceAll("\\", "/"))) return null;
			return { code: code.replace(/new URL\(\s*'[^']+',\s*import\.meta\.url\s*\)\.toString\(\)/g, "''"), map: null };
		},
	};
}
