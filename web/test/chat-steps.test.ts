import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatEntry, Visual } from "../../src/api.ts";
import { repeatedSteps } from "../src/chat-steps.ts";

/** A chat of steps, each named by what it returns. */
function chat() {
	const entries: ChatEntry[] = [];
	const calls: string[] = [];
	const id = () => `${entries.length}`;
	const did = (label: string, name: string, result: object, args: object = {}) => {
		calls.push(label);
		entries.push({ id: id(), type: "assistant", parts: [{ type: "call", id: label, name, args }] });
		entries.push({ id: id(), type: "result", callId: label, text: "", isError: false, pictures: [], ...result });
	};
	return {
		entries,
		did,
		asks: () => void entries.push({ id: id(), type: "user", text: "And now?", files: [], pictures: [] }),
		says: () => void entries.push({ id: id(), type: "assistant", parts: [{ type: "text", text: "One moment." }] }),
		reads: (label: string, past: string, result: object = {}) =>
			did(label, "read_thread", { text: JSON.stringify({ thread_id: past, title: `Chat ${past}` }), ...result }),
		/** The past chats of each reply, and the steps that show in their own place. */
		shown: () => {
			const { chats, taken } = repeatedSteps(entries, "own");
			const hidden = [...taken.values()].flat();
			return { chats: [...chats.values()].map((read) => read.map(({ id }) => id)), steps: calls.filter((label) => !hidden.includes(label)) };
		},
	};
}

test("a reply names each past chat it read once, and the next reply names it again", () => {
	const it = chat();
	it.asks();
	it.reads("a", "5");
	it.reads("b", "5");
	it.says();
	it.reads("c", "3");
	it.reads("d", "5");
	assert.deepEqual(it.shown(), { chats: [["5", "3"]], steps: [] });
	it.asks();
	it.reads("e", "5");
	assert.deepEqual(it.shown().chats, [["5", "3"], ["5"]]);
});

test("a read that failed or is still running keeps its own place", () => {
	const it = chat();
	it.reads("a", "5");
	it.reads("failed", "5", { isError: true });
	it.reads("running", "5");
	it.entries.pop();
	assert.deepEqual(it.shown(), { chats: [["5"]], steps: ["failed", "running"] });
});

test("a step that says the same of the same thing shows once, and any other shows", () => {
	const it = chat();
	const visual = (label: string, visual: Visual) => it.did(label, "execute", { visual });
	const fits = (label: string, review: number, pin = "box.v1", revision = 1) =>
		visual(label, { kind: "project", id: "lamp", revision, name: "Lamp", assembly: { pin, version: 1, review, unknown: 0 } });
	fits("two to review", 2);
	fits("two again", 2, "box.v1", 2);
	fits("another design", 2, "lid.v1");
	fits("passed", 0);
	fits("two once more", 2);
	visual("checks v1", { kind: "checks", design: "box", version: 1 });
	visual("checks v1 again", { kind: "checks", design: "box", version: 1 });
	visual("checks v2", { kind: "checks", design: "box", version: 2 });
	const notes = (label: string, text: string, said: string) => it.did(label, "note_project", { text: said }, { project: "lamp", text });
	notes("noted", "60 mm wide", "Noted in Lamp.");
	notes("noted again", "60 mm wide", "Already noted.");
	notes("another note", "Eight screws", "Noted in Lamp.");
	it.did("sliced", "slice_model", { text: "{}" });
	it.did("sliced again", "slice_model", { text: "{}" });
	const photo = { pictures: ["api/images/1/0"] };
	it.did("photo", "camera_snapshot", photo);
	it.did("photo again", "camera_snapshot", photo);
	assert.deepEqual(it.shown().steps, [
		"two to review",
		"another design",
		"passed",
		"two once more",
		"checks v1",
		"checks v2",
		"noted",
		"another note",
		"sliced",
		"sliced again",
		"photo",
		"photo again",
	]);
});
