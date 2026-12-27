import { afterEach, describe, expect, it, vi } from "vitest";
import { codexArtifactsOffArgs, isArtifactsOffEnv } from "../../shared/artifacts-switch";
import { artifactsDisabled } from "../../shared/types";
import { __setCodexProfileV2Override, applyArtifactsOffEnv } from "../agents";

afterEach(() => {
	__setCodexProfileV2Override(null);
	vi.unstubAllEnvs();
});

describe("dev3 artifacts turned off", () => {
	it("is a project choice first, then the global one, and the template modes never count as off", () => {
		expect(artifactsDisabled({}, null)).toBe(false);
		expect(artifactsDisabled({}, { artifactTemplate: "disabled" })).toBe(true);
		expect(artifactsDisabled({ artifactTemplate: "on" }, { artifactTemplate: "disabled" })).toBe(false);
		expect(artifactsDisabled({ artifactTemplate: "disabled" }, {})).toBe(true);
		expect(artifactsDisabled({ artifactTemplate: "off" }, {})).toBe(false);
		expect(isArtifactsOffEnv({ DEV3_ARTIFACT_TEMPLATE: "off" })).toBe(false);
	});

	it("Codex hides the skills only where the version takes them by name; an older one would refuse to start", () => {
		expect(codexArtifactsOffArgs("codex-cli 0.177.1")).toEqual([
			"-c", 'skills.config=[{name="dev3-artifact",enabled=false},{name="dev3-share-artifact",enabled=false}]',
		]);
		expect(codexArtifactsOffArgs("codex-cli 0.115.0")).toEqual([]);
		expect(codexArtifactsOffArgs(null)).toEqual([]);
	});

	it("OpenCode gets its rule beside the user's own `skill` permission, and never over a permission env they set", async () => {
		vi.stubEnv("OPENCODE_PERMISSION", undefined);
		const launch = async (projectEnv: Record<string, string>) => {
			const extraEnv: Record<string, string> = {};
			await applyArtifactsOffEnv("opencode", undefined, extraEnv, { artifactsOff: true, projectEnv });
			return extraEnv;
		};
		const { OPENCODE_PERMISSION } = await launch({});
		expect(JSON.parse(OPENCODE_PERMISSION!)).toEqual({ "skill*": { "dev3-artifact": "deny", "dev3-share-artifact": "deny" } });
		expect(await launch({ OPENCODE_PERMISSION: '{"bash":"deny"}' })).toEqual({});
	});
});
