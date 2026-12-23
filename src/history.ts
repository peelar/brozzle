// Going back and forward through a design's versions, in the studio and its pages. Nothing here deletes a version.
//
// Each version names the one it was made from, so versions form a tree. `current` is the one the person is on, and `tip`
// ends the line that back and forward follow: back goes towards the first version, forward towards the tip.
type Tree = { versions: readonly { number: number; from?: number | undefined }[]; current?: number | undefined; tip?: number | undefined };

const newestOf = ({ versions }: Tree) => Math.max(...versions.map(({ number }) => number));
const known = (tree: Tree, number: number | undefined) => (tree.versions.some((version) => version.number === number) ? number! : newestOf(tree));

/** The number of the version a design is on: the one gone to, else the newest. */
export const currentOf = (tree: Tree): number => known(tree, tree.current);

/** The version before `number`. Versions from before `from` was kept came one after the other. */
function parentOf({ versions }: Tree, number: number): number | undefined {
	const from = versions.find((version) => version.number === number)?.from;
	const before = versions.flatMap((version) => (version.number < number ? [version.number] : []));
	return from !== undefined && before.includes(from) ? from : before.length ? Math.max(...before) : undefined;
}
const childOf = (tree: Tree, number: number): number | undefined =>
	tree.versions
		.filter((version) => parentOf(tree, version.number) === number)
		.map((version) => version.number)
		.sort((a, b) => b - a)[0];

/** From the tip back to the first version. */
function lineOf(tree: Tree): number[] {
	const line: number[] = [];
	for (let number: number | undefined = known(tree, tree.tip); number !== undefined; number = parentOf(tree, number)) line.push(number);
	return line;
}

export const backFrom = (tree: Tree, number = currentOf(tree)): number | undefined => parentOf(tree, number);
/** Along the line. From a version beside it, towards what was made from that one last. */
export function forwardFrom(tree: Tree, number = currentOf(tree)): number | undefined {
	const line = lineOf(tree);
	const at = line.indexOf(number);
	return at < 0 ? childOf(tree, number) : line[at - 1];
}

/** Where a design is after going to a version. A version beside the line starts a line of its own. */
export function goneTo(tree: Tree, number: number): { current: number; tip: number } {
	const line = lineOf(tree);
	if (line.includes(number)) return { current: number, tip: line[0]! };
	let tip = number;
	for (let next = childOf(tree, tip); next !== undefined; next = childOf(tree, tip)) tip = next;
	return { current: number, tip };
}
