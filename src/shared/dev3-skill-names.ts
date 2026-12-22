import { HARNESS_CHARTS_SKILL_NAME } from "./harness-charts-skill";
import { HARNESS_UI_BLOCKS_SKILL_NAME } from "./harness-ui-blocks-skill";

/** Claude Code skills by name, installed under `<claude config dir>/skills/`; most go to `~/.agents/skills` too. */
export const CLAUDE_SKILL_NAMES = [
	"dev3",
	"dev3-project-config",
	"dev3-tmux",
	"dev3-extensions",
	"dev3-bug-hunter",
	"ask-dev3",
	"dev3-artifact",
	"dev3-share-artifact",
	"dev3-coordinator",
] as const;

/** Skills only dev3's own harness reads, from `<dev3 home>/harness-skills`. */
export const HARNESS_SKILL_NAMES = [HARNESS_UI_BLOCKS_SKILL_NAME, HARNESS_CHARTS_SKILL_NAME] as const;

/** Every skill name dev3 installs. A project never supplies one of them to a dev3 Agent. */
export const DEV3_SKILL_NAMES: ReadonlySet<string> = new Set([...CLAUDE_SKILL_NAMES, ...HARNESS_SKILL_NAMES]);
