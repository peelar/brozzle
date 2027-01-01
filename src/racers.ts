// Which models to propose for a race, and which one a name means.
import type { AgentModel } from "./api.ts";

/** The families to propose, the strongest at design first. The newest connected one of each is named, so a new version needs no change here. */
const FAMILIES = ["fable", "astra", "grok", "gemini", "opus", "sonnet", "sol", "glm", "kimi", "qwen", "deepseek"];
const MOST_NAMED = 12;

const words = (text: string) =>
	text
		.toLowerCase()
		.split(/[^a-z0-9.]+/)
		.filter(Boolean);
/** 4.20 is older than 4.7, as the makers count. */
const versionOf = ({ name, id }: AgentModel) => Number.parseFloat(/\d+(?:\.\d+)?/.exec(name)?.[0] ?? /\d+(?:[.-]\d+)?/.exec(id)?.[0]?.replace("-", ".") ?? "0");

/**
 * The model a name means: that exact one, or else the newest with all its words, such as the newest Grok for “grok”.
 * Of several of one version it is the plain one, not its fast, free or preview kind.
 */
export function findModel(models: readonly AgentModel[], name: string): AgentModel | undefined {
	const exact = name.trim().toLowerCase();
	const same = models.find((model) => [model.name, model.id].some((one) => one.toLowerCase() === exact));
	if (same) return same;
	const asked = words(name);
	if (!asked.length) return undefined;
	const matching = models.filter((model) => {
		const own = new Set([...words(model.name), ...words(model.id)]);
		return asked.every((word) => own.has(word));
	});
	return matching.toSorted((a, b) => versionOf(b) - versionOf(a) || words(a.name).length - words(b.name).length)[0];
}

/** Whether the agent may offer a race by itself: only between models of more than one provider. */
export const canSuggest = (models: readonly AgentModel[]) => new Set(models.map(({ provider }) => provider)).size > 1;

/** Claude Code says “Fable 5.2” where others say “Claude Fable 5.2”. */
const plain = (name: string) => name.replace(/^Claude /, "");

/** The models worth proposing, one of each family, then the recommended ones. */
export function racersToName(models: readonly AgentModel[]): AgentModel[] {
	const recommended = models.filter(({ recommendation }) => recommendation).toSorted((a, b) => a.recommendation!.rank - b.recommendation!.rank);
	const named = [...FAMILIES.flatMap((family) => findModel(models, family) ?? []), ...recommended];
	const unique = named.filter((model, index) => named.findIndex(({ name }) => plain(name) === plain(model.name)) === index);
	return (unique.length >= 2 ? unique : models).slice(0, MOST_NAMED);
}
