/**
 * How "dev3 artifacts: Off" reaches an agent CLI. The artifact skills are installed once for every project, so each
 * launch hides them through whatever that CLI offers. See `decisions/2026/12/24/dev3-artifacts-off-per-project.md`.
 */
import { type CliVersion, isCliVersionAtLeast, parseCliVersion } from "./agent-model-cli-requirements";

/** Set to `off` in the env of an agent whose project has dev3 artifacts turned off; absent otherwise. */
export const ARTIFACTS_ENV = "DEV3_ARTIFACTS";
export const ARTIFACTS_ENV_OFF: Readonly<Record<string, string>> = { [ARTIFACTS_ENV]: "off" };

export const isArtifactsOffEnv = (env: Readonly<Record<string, string | undefined>> | undefined): boolean => env?.[ARTIFACTS_ENV] === "off";

/** The installed skills that exist only to make or share a dev3 artifact. */
export const ARTIFACT_SKILL_NAMES = ["dev3-artifact", "dev3-share-artifact"] as const;

/** Claude Code settings: the model no longer sees the skills, and the user can still type `/dev3-artifact`. */
export const CLAUDE_ARTIFACT_SKILL_OVERRIDES: Readonly<Record<string, string>> = Object.fromEntries(
	ARTIFACT_SKILL_NAMES.map((name) => [name, "user-invocable-only"]),
);

/** The first Codex that takes a skill by `name`; an older one demands `path` and refuses to start. */
const CODEX_SKILL_BY_NAME_VERSION: CliVersion = { major: 0, minor: 120, patch: 0 };

/** Codex `-c` args that hide the skills, or none when the installed version cannot take them. */
export function codexArtifactsOffArgs(versionText: string | null): string[] {
	if (!isCliVersionAtLeast(versionText === null ? null : parseCliVersion(versionText), CODEX_SKILL_BY_NAME_VERSION)) return [];
	return ["-c", `skills.config=[${ARTIFACT_SKILL_NAMES.map((name) => `{name="${name}",enabled=false}`).join(",")}]`];
}

/** OpenCode V1 `OPENCODE_PERMISSION`: a denied skill leaves the prompt. The key is a wildcard because a plain `skill`
 *  would replace the user's own `"skill": "deny"` and show every other skill. */
export const OPENCODE_ARTIFACTS_OFF_PERMISSION = JSON.stringify({ "skill*": Object.fromEntries(ARTIFACT_SKILL_NAMES.map((name) => [name, "deny"])) });

/** Gemini system defaults, its lowest settings layer: `skills.disabled` lists are merged with the user's. */
export const GEMINI_ARTIFACTS_OFF_DEFAULTS = JSON.stringify({ skills: { disabled: ARTIFACT_SKILL_NAMES } });

/**
 * Source spliced into the generated pi and omp extension: before each turn it drops the skills from the system prompt.
 * pi passes one string with a `<skill>` element per skill, omp an array of parts with a `- name: hint` line.
 */
export const PI_FAMILY_ARTIFACTS_OFF_SOURCE = `	if (process.env.${ARTIFACTS_ENV} === "off") {
		const hiddenSkills = "(?:${ARTIFACT_SKILL_NAMES.join("|")})";
		const element = new RegExp("\\\\n[ \\\\t]*<skill>\\\\s*<name>" + hiddenSkills + "</name>[\\\\s\\\\S]*?</skill>", "g");
		const line = new RegExp("\\\\n- " + hiddenSkills + ": [^\\\\n]*", "g");
		const strip = (text: unknown): unknown => (typeof text === "string" ? text.replace(element, "").replace(line, "") : text);
		pi.on("before_agent_start", (event: { systemPrompt?: unknown }) => {
			const prompt = event?.systemPrompt;
			if (typeof prompt === "string") return { systemPrompt: strip(prompt) };
			if (Array.isArray(prompt)) return { systemPrompt: prompt.map(strip) };
			return undefined;
		});
	}

`;
