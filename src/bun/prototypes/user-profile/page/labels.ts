import { ANY_DOMAIN, type Claim, type Confidence, type Outcome } from "../profile";

const DOMAIN_WORDS: Record<string, string> = { "video-editing": "video editing" };
export const domainLabel = (domain: string) => DOMAIN_WORDS[domain] ?? domain.replaceAll("-", " ");
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export const ATTRIBUTES: Record<string, { label: string; values: Record<string, string> }> = {
	"knowledge.level": { label: "Knowledge", values: { newcomer: "New to it", working: "Knows the basics", expert: "Expert" } },
	"goal.mode": { label: "Goal", values: { decide: "Make a decision", understand: "Understand it", remember: "Remember it" } },
	"preference.length": { label: "Answer length", values: { short: "Short", standard: "Standard", detailed: "Detailed" } },
	"preference.comparison": { label: "Comparisons", values: { table: "As a table", prose: "In sentences" } },
	"feedback.explanation": { label: "Earlier explanations", values: { "too-basic": "Too basic", "too-dense": "Too dense", "missing-context": "Missed context" } },
};
export const attributeOf = (claim: Pick<Claim, "kind" | "attribute">) => ATTRIBUTES[`${claim.kind}.${claim.attribute}`];
export const valueLabel = (claim: Claim, value = claim.value) => attributeOf(claim).values[value] ?? value;
export const claimTitle = (claim: Claim) =>
	claim.domain === ANY_DOMAIN ? attributeOf(claim).label : `${capital(domainLabel(claim.domain))} · ${attributeOf(claim).label.toLowerCase()}`;
export const confidenceLabel: Record<Confidence, string> = { high: "High confidence", medium: "Medium confidence", low: "Low confidence" };
export const refusalLabel: Record<Extract<Outcome, { status: "refused" }>["reason"], string> = {
	"foreign-code": "it runs someone else’s code",
	unidentified: "dev3 could not tell who sent it",
	invalid: "the record had a field or value that is not allowed",
	"queue-full": "too many suggestions were already waiting",
};
export const dateLabel = (at: number) => new Date(at).toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
