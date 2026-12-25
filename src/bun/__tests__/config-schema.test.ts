import { describe, it, expect } from "vitest";
import { TRUSTED_LAYERS_ONLY_CONFIG_KEYS, UNION_ACROSS_LAYERS_CONFIG_KEYS, getFieldSpec, migrateConfig } from "../../shared/config-schema";

describe("config schema registry", () => {
	it("keeps the set of the security boundary: the command-bearing keys plus extraClonePaths", () => {
		expect([...TRUSTED_LAYERS_ONLY_CONFIG_KEYS].sort()).toEqual(
			["builtinColumnAgents", "cleanupScript", "devScript", "devServers", "env", "extraClonePaths", "setupScript", "setupScriptLaunchMode"].sort(),
		);
		expect(getFieldSpec("extraClonePaths").executes).toBeUndefined();
		expect([...UNION_ACROSS_LAYERS_CONFIG_KEYS]).toEqual(["extraClonePaths"]);
	});
});

describe("migrateConfig", () => {
	it("runs each step in order, stamps the new version, and fails loudly on a missing step", () => {
		const migrations = {
			1: (c: Record<string, unknown>) => ({ ...c, renamed: c.old, old: undefined }),
			2: (c: Record<string, unknown>) => ({ ...c, step2: true }),
		};
		const result = migrateConfig({ old: "v" }, migrations, 3);
		expect(result.migrated).toBe(true);
		expect(result.config).toMatchObject({ renamed: "v", step2: true, schemaVersion: 3 });
		// A missing step fails loudly.
		expect(() => migrateConfig({}, {}, 2)).toThrow("No config migration from schema 1 to 2");
	});
});

