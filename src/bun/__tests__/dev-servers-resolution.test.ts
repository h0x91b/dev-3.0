/**
 * The rules every consumer of the dev-server list obeys: what a project
 * declares, which server an unnamed command means, and which declarations are
 * refused outright. The backend, the CLI bridge and the renderer all read this
 * one resolver, so a disagreement between them is impossible by construction.
 */
import { describe, it, expect } from "vitest";
import type { Project } from "../../shared/types";
import { DEV_SERVER_NAME_REQUIRED_CODE, resolveDevServerRef, resolveDevServers } from "../../shared/dev-servers";

function project(over: Partial<Pick<Project, "devScript" | "devServers">>): Pick<Project, "devScript" | "devServers"> {
	return { devScript: "", ...over };
}

describe("resolveDevServers", () => {
	it("reads a bare devScript as the single server named dev", () => {
		const { servers, errors } = resolveDevServers(project({ devScript: "bun run dev" }));
		expect(errors).toEqual([]);
		expect(servers).toHaveLength(1);
		expect(servers[0]).toMatchObject({ name: "dev", script: "bun run dev", isDefault: true, ports: [] });
		// An empty devScript declares nothing.
		expect(resolveDevServers(project({ devScript: "   " })).servers).toEqual([]);
	});

	it("rejects an invalid name, an empty script and a cwd outside the worktree", () => {
		const { errors, servers } = resolveDevServers(project({
			devServers: {
				"Bad Name": { script: "x" },
				empty: { script: "  " },
				escapee: { script: "x", cwd: "../elsewhere" },
				absolute: { script: "x", cwd: "/etc" },
				fine: { script: "x", cwd: "packages/api" },
			},
		}));
		expect(servers.map((server) => server.name)).toEqual(["fine"]);
		expect(errors).toHaveLength(4);
	});
});

describe("resolveDevServerRef", () => {
	const severalNoDefault = resolveDevServers(project({ devServers: { api: { script: "x" }, web: { script: "y" } } }));

	it("refuses to guess between several servers, and names them", () => {
		const picked = resolveDevServerRef(severalNoDefault);
		expect(picked).not.toHaveProperty("server");
		if ("server" in picked) throw new Error("unreachable");
		expect(picked.code).toBe(DEV_SERVER_NAME_REQUIRED_CODE);
		expect(picked.candidates).toEqual(["api", "web"]);
		expect(picked.error).toContain("api, web");
	});
});

