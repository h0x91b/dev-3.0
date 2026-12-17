import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { buildKitCss } from "./src/shared/ui-kit/kit-css";
import { VITE_DEV_PORT_ENV, viteDevPort } from "./src/shared/vite-dev-server";

// `app.css?dev3-ui-kit` is the artifact starter's stylesheet reduced to its
// marked control regions and scoped to `.dev3-ui`: one source for both UIs.
function dev3UiKitCss(): Plugin {
	return {
		name: "dev3-ui-kit-css",
		enforce: "pre",
		transform: {
			filter: { id: /\/artifact-template\/app\.css\?dev3-ui-kit$/ },
			handler(code) {
				return { code: buildKitCss(code), map: null };
			},
		},
	};
}

export default defineConfig(({ command }) => {
	const port = viteDevPort(process.env);
	// The dev-channel window only probes the task's own port, so a dev server
	// anywhere else would be invisible — refuse to start one instead.
	if (command === "serve" && port === null) {
		throw new Error(`vite dev server needs a task-allocated port: ${VITE_DEV_PORT_ENV} is not set (run it inside a dev3 task with portCount >= 2)`);
	}
	return {
		plugins: [react(), dev3UiKitCss()],
		root: "src/mainview",
		// envDir defaults to `root`, so without this a repo-root .env is silently
		// ignored — and that is where .env.example tells you to put it.
		envDir: "../..",
		define: {
			"globalThis.__DEV3_BROWSER_RPC_PORT": JSON.stringify(19191),
		},
		build: {
			outDir: "../../dist",
			emptyOutDir: true,
		},
		server: {
			port: port ?? undefined,
			strictPort: true,
		},
	};
});
