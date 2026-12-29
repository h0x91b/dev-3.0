/** What dev3's built-in agent is called. A rename starts and ends here: every interface, CLI and skill text reads it (`scripts/own-agent-name-guard.ts`). */
export const OWN_AGENT_NAME = "Bobr";

/** What it is, per interface language: shown with the name wherever a person may meet it for the first time. */
export const OWN_AGENT_WHAT = {
	en: "dev3's built-in agent",
	ru: "встроенный агент dev3",
	es: "el agente integrado de dev3",
	"pt-BR": "o agente embutido no dev3",
} as const;

export const OWN_AGENT_FULL_NAME = {
	en: `${OWN_AGENT_NAME}, ${OWN_AGENT_WHAT.en}`,
	ru: `${OWN_AGENT_NAME}, ${OWN_AGENT_WHAT.ru}`,
	es: `${OWN_AGENT_NAME}, ${OWN_AGENT_WHAT.es}`,
	"pt-BR": `${OWN_AGENT_NAME}, ${OWN_AGENT_WHAT["pt-BR"]}`,
} as const;

const line = (what: string) => (what.startsWith("dev3") ? what : `${what[0].toUpperCase()}${what.slice(1)}`);

/** The same as the start of a sentence under the name; "dev3" itself never takes a capital. */
export const OWN_AGENT_LINE = {
	en: line(OWN_AGENT_WHAT.en),
	ru: line(OWN_AGENT_WHAT.ru),
	es: line(OWN_AGENT_WHAT.es),
	"pt-BR": line(OWN_AGENT_WHAT["pt-BR"]),
} as const;

/** The refusal every host call gives while its switch is off. */
export const OWN_AGENT_OFF = `${OWN_AGENT_FULL_NAME.en}, is off`;

export const OWN_AGENT_FORMER_NAME = "dev3 Agent";

/** A searched text, with the names people knew the agent by wherever it says the present one. */
export function withFormerAgentNames(text: string): string {
	return text.includes(OWN_AGENT_NAME) ? `${text} ${OWN_AGENT_FORMER_NAME} harness` : text;
}
