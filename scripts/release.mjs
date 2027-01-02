import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import desktop from "../desktop/package.json" with { type: "json" };

const compare = new Intl.Collator("en", { numeric: true }).compare;
const target = (version) => version.split("-")[0];

export function plan({ stable, nightly, requested, promote, changed }) {
	if (promote) return nightly && compare(target(nightly), stable) > 0 ? target(nightly) : undefined;
	if (!changed) return;
	const [major, minor, patch] = stable.split(".");
	const next = [`${major}.${minor}.${Number(patch) + 1}`, requested, ...(nightly ? [target(nightly)] : [])].sort(compare).at(-1);
	const sequence = nightly && target(nightly) === next ? Number(nightly.split(".").at(-1)) + 1 : 1;
	return `${next}-nightly.${sequence}`;
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const inputs = [
	"src",
	"web",
	"desktop",
	"claude-desktop",
	"cad",
	"scripts",
	"site",
	"infra",
	"Dockerfile",
	".dockerignore",
	"package.json",
	"bun.lock",
	":(exclude)web/test",
	":(exclude)web/verify",
	":(exclude)**/*.md",
	":(exclude)**/*.test.*",
	":(exclude)scripts/check-push.mjs",
];

if (import.meta.main) {
	const tags = git("tag", "--merged", "HEAD", "--list", "v[0-9]*")
		.split("\n")
		.map((tag) => tag.slice(1))
		.sort(compare);
	const stable = tags.filter((tag) => /^\d+\.\d+\.\d+$/.test(tag)).at(-1);
	const nightly = tags.filter((tag) => /^\d+\.\d+\.\d+-nightly\.\d+$/.test(tag)).at(-1);
	if (!stable) throw new Error("Missing stable release history");
	const latest = nightly && compare(target(nightly), stable) > 0 ? nightly : stable;
	// A tag is reserved only after all builds pass. Finish interrupted publication before allocating another version.
	const published = JSON.parse(execFileSync("gh", ["release", "list", "--exclude-drafts", "--limit", "3", "--json", "tagName"], { encoding: "utf8" }));
	const pending = !published.some(({ tagName }) => tagName === "v" + latest);
	const promote = process.env.CHANNEL === "stable";
	const changed = !!git("diff", "--name-only", "v" + latest, "HEAD", "--", ...inputs);
	const version = pending ? latest : plan({ stable, nightly, requested: desktop.version, promote, changed });
	if (version) {
		const ref = pending ? "v" + latest : promote ? "v" + nightly : "HEAD";
		const sha = git("rev-parse", ref + "^{commit}");
		const channel = version.includes("-nightly.") ? "nightly" : "stable";
		const previous = pending && latest === stable ? tags.filter((tag) => !tag.includes("-") && tag !== stable).at(-1) : stable;
		console.log(`Release v${version} from ${sha}`);
		appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\nsha=${sha}\nchannel=${channel}\nprevious=v${previous}\n`);
	} else console.log("Nothing to release.");
}
