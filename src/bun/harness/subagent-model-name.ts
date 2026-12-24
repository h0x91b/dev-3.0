/**
 * Finds the model a user meant by a loose name ("luna-6.1", "opus") among the models their accounts serve now. It never
 * guesses: a name that fits several models, or none, comes back as an error with the close ones.
 */
import { harnessProviderName, providerFamily } from "../../shared/harness-accounts";
import type { HarnessModelOption } from "../../shared/harness-conversation";
import type { RoutePayment } from "../../shared/harness-subagent-roles";

export interface NamedModel {
	option: HarnessModelOption;
	payment: RoutePayment;
	/** Its account is the one the user chose for the provider's subagents. */
	chosen: boolean;
}

export type FoundModel = { ok: true; model: NamedModel } | { ok: false; why: "unknown" | "ambiguous"; close: HarnessModelOption[] };

const MAX_CLOSE = 8;
/** Words every model of a maker carries: alone they name none. */
const MAKERS: ReadonlySet<string> = new Set(["gpt", "chatgpt", "openai", "claude", "anthropic", "gemini", "google"]);

interface Words {
	words: Set<string>;
	/** "5.5" for `opus-5-5` too; empty when the name has none. */
	version: string;
	/** A dated snapshot's `20261001`. */
	date: string;
}

function wordsOf(text: string): Words {
	const result: Words = { words: new Set(), version: "", date: "" };
	const tokens = text.toLowerCase().split(/[^a-z0-9.]+/).flatMap((token) => /^([a-z]+)(\d[\d.]*)$/.exec(token)?.slice(1) ?? [token]).map((token) => token.replace(/^\.+|\.+$/g, "")).filter(Boolean);
	for (const token of tokens) {
		if (!/^\d+(?:\.\d+)*$/.test(token)) result.words.add(token);
		else if (/^\d{6,}$/.test(token)) result.date = token;
		else result.version = result.version ? `${result.version}.${token}` : token;
	}
	return result;
}

const compareVersions = (a: string, b: string): number => {
	const [left, right] = [a.split("."), b.split(".")];
	for (let i = 0; i < Math.max(left.length, right.length); i++) {
		const diff = Number(left[i] ?? 0) - Number(right[i] ?? 0);
		if (diff) return diff;
	}
	return 0;
};
const within = (inner: ReadonlySet<string>, outer: ReadonlySet<string>) => [...inner].every((word) => outer.has(word));
const refOf = ({ provider, id }: HarnessModelOption) => `${provider}/${id}`;
export const modelChoiceText = (option: HarnessModelOption) => `${option.name} (${refOf(option)})`;

const unique = (options: HarnessModelOption[]) => [...new Map(options.map((option) => [`${providerFamily(option.provider)}/${option.id}`, option])).values()];

/** The same model from several providers or keys: the user's chosen account first, then a subscription; null when that leaves two bills. */
function onePayer(models: NamedModel[]): NamedModel | null {
	const chosen = models.filter((model) => model.chosen);
	const paid = (chosen.length ? chosen : models).filter((model, _, all) => model.payment === "subscription" || !all.some((other) => other.payment === "subscription"));
	return new Set(paid.map(({ option }) => providerFamily(option.provider))).size === 1 ? paid[0] : null;
}

export function findModel(name: string, models: readonly NamedModel[]): FoundModel {
	const asked = name.trim().toLowerCase();
	const options = models.map((model) => model.option);
	const exact = models.filter(({ option }) => [refOf(option), option.id, option.name].some((known) => known.toLowerCase() === asked));
	if (exact.length) {
		const model = onePayer(exact);
		return model ? { ok: true, model } : { ok: false, why: "ambiguous", close: unique(exact.map(({ option }) => option)) };
	}
	const query = wordsOf(name);
	const known = models.map((model) => {
		const id = wordsOf(model.option.id);
		// The id says which model it is; the display name and the provider only help to find it.
		const all = new Set([...id.words, ...wordsOf(model.option.name).words, ...wordsOf(`${model.option.provider} ${harnessProviderName(model.option.provider)}`).words]);
		return { model, id, all, line: [...id.words].sort().join(" "), version: id.version || wordsOf(model.option.name).version };
	});
	const fits = query.words.size ? known.filter(({ all, version, id }) => within(query.words, all) && (!query.version || version === query.version) && (!query.date || id.date === query.date)) : [];
	if (fits.length === 0) {
		const score = ({ all, version }: (typeof known)[number]) => [...query.words].filter((word) => all.has(word) && !MAKERS.has(word)).length * 2 + (query.version && version === query.version ? 1 : 0);
		const near = known.filter((each) => score(each) > 0).sort((a, b) => score(b) - score(a) || compareVersions(b.version, a.version));
		return { ok: false, why: "unknown", close: unique(near.length ? near.map(({ model }) => model.option) : options).slice(0, MAX_CLOSE) };
	}
	const ambiguous = (): FoundModel => ({ ok: false, why: "ambiguous", close: unique([...fits].sort((a, b) => compareVersions(b.version, a.version)).map(({ model }) => model.option)).slice(0, MAX_CLOSE) });
	const lines = [...new Set(fits.map(({ line }) => line))];
	// "luna" is the plain Luna, not its mini: the one line whose words every other fitting line has too.
	const plain = lines.length === 1 ? lines[0] : lines.find((line) => lines.every((other) => within(new Set(line.split(" ")), new Set(other.split(" ")))));
	const namesOnlyMaker = !query.version && within(query.words, MAKERS);
	if (plain === undefined || (namesOnlyMaker && lines.length > 1)) return ambiguous();
	const line = fits.filter((each) => each.line === plain);
	const onChosen = line.filter(({ model }) => model.chosen);
	const pool = onChosen.length ? onChosen : line;
	const newest = pool.map(({ version }) => version).sort(compareVersions).pop() ?? "";
	const same = pool.filter(({ version }) => version === newest);
	// An alias before its dated snapshots, else the latest of them.
	const best = same.some(({ id }) => !id.date) ? "" : same.map(({ id }) => id.date).sort().pop();
	const model = onePayer(same.filter(({ id }) => id.date === best).map((each) => each.model));
	return model ? { ok: true, model } : ambiguous();
}
