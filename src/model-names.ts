// One way to write a model's name, whichever provider lists it: “Claude Fable 5.2”, “GPT-6.3 Astra”, “Grok 4.7”.

/** How makers write words that a capital letter alone gets wrong. */
const WRITTEN = new Map(["GPT", "GLM", "OSS", "VL", "TEE", "AI", "DeepSeek", "MiniMax", "MiMo", "SubQ"].map((word) => [word.toLowerCase(), word]));

function write(word: string): string {
	const known = WRITTEN.get(word);
	if (known) return known;
	// A size such as 70b or a3b. OpenAI's o3 and 4o stay small, and so does a name that has capitals of its own.
	if (/^a?\d+(\.\d+)?[bmt]$/.test(word)) return word.toUpperCase();
	if (/^o\d/.test(word) || /[A-Z]/.test(word)) return word;
	return word.charAt(0).toUpperCase() + word.slice(1);
}

function fromId(id: string): string {
	const [path = id, ...tags] = id.split(":");
	const name = path
		.slice(path.lastIndexOf("/") + 1)
		// Some write a version 5.2 as 5-2. Longer numbers are dates.
		.replace(/(?<=[-_]\d{1,2})-(?=\d{1,2}(?:[-_]|$))/g, ".")
		.split(/[-_\s]+/)
		.filter(Boolean)
		.map(write)
		.join(" ")
		.replace(/\bGPT (?=\d|OSS)/, "GPT-");
	return [name || id, ...tags.map((tag) => `(${write(tag)})`)].join(" ");
}

/** The name to show for a model: what its provider calls it, without the maker in front, or else one made of its id. */
export function modelName(id: string, given?: unknown): string {
	const name = typeof given === "string" ? given.trim().replace(/\s+/g, " ") : "";
	return name && name !== id ? name.replace(/^[^:]+: (?=\S)/, "") : fromId(id);
}
