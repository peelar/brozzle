import assert from "node:assert/strict";
import { test } from "node:test";
import type { AssistantPart, ChatEntry, Draft } from "../../src/api.ts";
import { designCards } from "../src/chat-design.ts";

/** A chat written as what happens in it, with ids that count up. */
function chat() {
	const entries: ChatEntry[] = [];
	let n = 0;
	const id = () => `${++n}`;
	const calls = (words: string, name: string, args: object, result: object = {}) => {
		const call = `c${id()}`;
		const parts: AssistantPart[] = [...(words ? [{ type: "text" as const, text: words }] : []), { type: "call", id: call, name, args }];
		entries.push({ id: id(), type: "assistant", parts });
		entries.push({ id: id(), type: "result", callId: call, text: "", isError: false, pictures: [], ...result });
		return entries.at(-1)!.id;
	};
	return {
		entries,
		asks: (text: string) => void entries.push({ id: id(), type: "user", text, files: [], pictures: [] }),
		says: (text: string) => void entries.push({ id: id(), type: "assistant", parts: [{ type: "text", text }] }),
		happens: (text: string) => void entries.push({ id: id(), type: "event", text }),
		changes: (words = "", args: object = {}) => calls(words, "batch", args),
		saves: (design: string, version: number, words = "") => calls(words, "save_version", {}, { saved: { design, version, size: [1, 2, 3] } }),
		looks: (args: object = {}) => calls("", "screenshot", args),
		calls,
	};
}
const draft = (base: Draft["base"]): Draft => ({ revision: 1, name: "Clicker", base, bodies: 1, parameters: [], undo: 0, redo: 0, problems: [] });
/** Each card as `design vN`, with its remarks, and `*` on the open one. */
const shown = (entries: ChatEntry[], live: Draft | null = null) =>
	[...designCards(entries, live).after.values()]
		.flat()
		.map(({ saved, isLive, isOpen, remarks }) => [
			`${saved ? `${saved.design} v${saved.version}` : "new"}${isLive ? " live" : ""}${isOpen ? " *" : ""}`,
			...remarks,
		]);

test("a request has one card, which the agent's own corrections update", () => {
	const it = chat();
	it.asks("A clicker");
	it.says("I'll draft a clicker.");
	it.changes();
	const key = () => [...designCards(it.entries, it.entries.some(({ type }) => type === "result") ? draft(null) : null).after.values()].flat()[0]!.key;
	const first = key();
	it.saves("clicker", 1);
	it.changes("The rails are thin.");
	assert.deepEqual(shown(it.entries, draft({ id: "clicker", version: 1 })), [["clicker v1 live *", "The rails are thin."]]);
	it.saves("clicker", 2);
	it.says("Here it is.");
	assert.deepEqual(shown(it.entries), [["clicker v2 *", "The rails are thin."]]);
	const { after, taken } = designCards(it.entries, null);
	assert.equal([...after.values()].flat()[0]!.key, first, "the 3D view stays from the first shape on");
	assert.equal(taken.get(it.entries.at(-1)!.id), undefined, "the answer stays in the chat");

	// He asks for a change, and sees what each request gave him.
	it.asks("Rounder, please");
	assert.deepEqual(shown(it.entries), [["clicker v2 *", "The rails are thin."]]);
	it.changes();
	assert.deepEqual(shown(it.entries, draft({ id: "clicker", version: 2 })), [["clicker v2", "The rails are thin."], ["new live *"]]);
	it.saves("clicker", 3);
	assert.deepEqual(shown(it.entries), [["clicker v2", "The rails are thin."], ["clicker v3 *"]]);
});

test("each design of one answer has its own card, and the last one worked on is open", () => {
	const it = chat();
	it.asks("A box and a lid");
	it.changes();
	it.saves("box", 1);
	it.changes("Now the lid.");
	it.saves("lid", 1);
	assert.deepEqual(shown(it.entries), [["box v1"], ["lid v1 *"]]);
	it.changes("The box needs a groove.");
	it.saves("box", 2);
	const cards = shown(it.entries);
	assert.deepEqual(
		cards.map(([card]) => card),
		["box v2 *", "lid v1"],
	);
});

test("an answer to the agent's question is a request, a skipped one and news in the middle of the work are not", () => {
	const saves = (between: (it: ReturnType<typeof chat>) => void) => {
		const it = chat();
		it.asks("A hook");
		it.changes();
		it.saves("hook", 1);
		between(it);
		it.changes();
		it.saves("hook", 2);
		return shown(it.entries).map(([card]) => card);
	};
	assert.deepEqual(
		saves((it) => it.calls("", "ask_choice", {}, { text: "The user chose A: Thicker" })),
		["hook v1", "hook v2 *"],
	);
	assert.deepEqual(
		saves((it) => it.calls("", "ask_dimensions", {}, { text: "The user skipped measurements. Use editable estimates." })),
		["hook v2 *"],
	);
	assert.deepEqual(
		saves((it) => it.happens("Clip finished printing.")),
		["hook v2 *"],
	);
	assert.deepEqual(
		saves((it) => {
			it.says("Done.");
			it.happens("Came back");
		}),
		["hook v1", "hook v2 *"],
	);
});

test("a chat from before the agent modelled itself gets one card for its calls too", () => {
	const it = chat();
	it.asks("A hook");
	it.calls("I'll model it.", "design", {}, { saved: { design: "hook", version: 1, size: [1, 2, 3] } });
	it.calls("Too thin.", "design", {}, { saved: { design: "hook", version: 2, size: [1, 2, 3] } });
	it.asks("Another");
	it.calls("", "save_version", {}, { text: JSON.stringify({ design_id: "hook", version: 3, size_mm: [1, 2, 3] }) });
	assert.deepEqual(shown(it.entries), [["hook v2", "Too thin."], ["hook v3 *"]]);
});

test("a picture that repeats the card is left out, one that shows something else stays", () => {
	const it = chat();
	it.asks("A box");
	it.changes();
	const early = it.looks();
	it.changes();
	const same = it.looks({ view: "iso", path: "/x.png" });
	const [back, near] = [it.looks({ view: "back" }), it.looks({ camera: { yaw: 1 } })];
	it.saves("box", 1);
	const after = it.looks();
	it.changes("", { command: "inspect.section" });
	const inside = it.looks();
	const url = (id: string) => `api/images/${id}/0`;
	it.says([early, same, back, near, after, inside].map((id) => `![A view](${url(id)})`).join("\n"));
	assert.deepEqual([...designCards(it.entries, null).taken.get(it.entries.at(-1)!.id)!], [url(same), url(after)]);
	// The card has one color, so a picture with the parts in theirs says more, also after later changes.
	it.asks("Show the light bar lit");
	it.changes("", { commands: [{ command: "appearance.assign", params: { bodies: ["Light bar"], color: "#00e5ff" } }] });
	it.changes();
	const colored = it.looks({ view: "iso" });
	it.saves("box", 2);
	it.says(`![Lit](${url(colored)})`);
	assert.equal(designCards(it.entries, null).taken.get(it.entries.at(-1)!.id), undefined);
	// A design in parts has them in the card.
	assert.deepEqual([...designCards(it.entries, null, ({ version }) => version === 2).taken.get(it.entries.at(-1)!.id)!], [url(colored)]);
	// Without a design in the answer, the picture is all there is.
	it.asks("Show me");
	it.says(`![A view](${url(after)})`);
	assert.equal(designCards(it.entries, null).taken.get(it.entries.at(-1)!.id), undefined);
});

test("the assembly and the project go with the design they belong to", () => {
	const it = chat();
	it.asks("A case");
	it.changes();
	it.saves("case", 1);
	const guide = (id: string, version: number) => it.calls("", "make_instructions", {}, { visual: { kind: "instructions", design: "case", version, id } });
	const project = (revision: number) => it.calls("", "save_project", {}, { visual: { kind: "project", id: "p", revision, name: "Case" } });
	guide("a", 1);
	project(1);
	it.changes();
	it.saves("case", 2);
	guide("b", 2);
	project(2);
	const { after } = designCards(it.entries, null);
	const [card] = [...after.values()].flat();
	assert.deepEqual(
		card!.guides.map(({ id }) => id),
		["b"],
	);
	assert.deepEqual(
		card!.projects.map(({ revision }) => revision),
		[2],
	);
});

test("a picture in use goes with its design, which moves to the answer that asked for it", () => {
	const it = chat();
	const pictures = (design: string, version: number, id: string) => it.calls("", "show_in_use", {}, { visual: { kind: "scene", design, version, id } });
	const cards = () =>
		[...designCards(it.entries, null).after.values()].flat().map(({ saved, isOpen, inUse }) => [saved!.design, saved!.version, isOpen, inUse?.id]);
	it.asks("A case and a stand");
	it.saves("case", 1);
	it.saves("stand", 1);
	pictures("case", 1, "a");
	pictures("case", 1, "b");
	assert.deepEqual(cards(), [
		["case", 1, true, "b"],
		["stand", 1, false, undefined],
	]);
	it.asks("And the stand on my desk?");
	pictures("stand", 1, "c");
	assert.deepEqual(cards().slice(1), [
		["stand", 1, false, undefined],
		["stand", 1, true, "c"],
	]);
	const calls = it.entries.flatMap((entry) =>
		entry.type === "assistant" ? entry.parts.flatMap((part) => (part.type === "call" ? [[entry.id, part.id]] : [])) : [],
	);
	const { taken } = designCards(it.entries, null);
	for (const [entry, call] of calls) assert.ok(taken.get(entry!)?.has(call!), "the card replaces the call");
});
