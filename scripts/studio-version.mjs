import { execFileSync } from "node:child_process";
import { semver } from "bun";
import desktop from "../desktop/package.json" with { type: "json" };

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
// The Mac release workflow can advance the patch through a tag or the major/minor through package.json.
const tags = git("tag", "--merged", "HEAD", "--list", "v[0-9]*").split("\n");
const versions = tags.filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag)).map((tag) => tag.slice(1));
const version = [desktop.version, ...versions].sort(semver.order).at(-1);
console.log(`v${version}+${git("rev-parse", "HEAD").slice(0, 7)}`);
