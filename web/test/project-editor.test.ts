import assert from "node:assert/strict";
import { test } from "node:test";
import { Effect } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import type { Project } from "../../src/api.ts";
import { ProjectEditor } from "../src/project-editor.ts";

test("replacing a STEP model changes its size without losing the placement, holes or part fields", async (t) => {
	const reference = {
		width: 20,
		depth: 10,
		height: 4,
		mesh: "previous",
		x: 3,
		y: -2,
		z: 1,
		holes: [{ x: 2, y: 3, diameter: 2 }],
		access: { face: "front" as const, distance: 10 },
	};
	const part = { id: "board", name: "Board", variant: "Rev B", quantity: 2, owned: true, source: "", url: "", reference };
	const project: Project = { id: "clock", name: "Clock", revision: 2, parts: [part], chats: [], designs: [] };
	const imported = { width: 25, depth: 12, height: 5, mesh: "updated" };
	const saves: Project[] = [];
	t.mock.method(globalThis, "fetch", async (url: string, request: RequestInit) => {
		if (url === "/api/projects/reference" && request.body instanceof FormData && request.body.get("file") instanceof File) return Response.json(imported);
		assert.equal(url, "/api/projects");
		assert.ok(typeof request.body === "string");
		saves.push(JSON.parse(request.body));
		return Response.json(saves[0]);
	});
	await Effect.gen(function* () {
		const play = yield* HtmlPlay.make(ProjectEditor, { edit: { action: "part", index: 0, context: { project, projects: [project], chats: [], designs: [] } } });
		yield* play.change(HtmlLocator.label("STEP file"), { files: [new File([""], "board.step")] });
		yield* play.click(HtmlLocator.role("button", { name: "Save" }));
	}).pipe(Effect.scoped, Effect.provide(TestHost.layer()), Effect.runPromise);
	const checked = ["Width", "Depth", "Height"].map((size) => ({ size, by: "maker" }));
	assert.deepEqual(saves, [{ ...project, parts: [{ ...part, reference: { ...reference, ...imported, checked } }] }]);
});

test("taking out one place of several alike keeps how the others lie and what goes through the hole", async (t) => {
	const reference = {
		width: 15.6,
		depth: 15.6,
		height: 15,
		below: { width: 13.95, depth: 13.9, height: 8.3 },
		holes: [],
		x: 1,
		y: 2,
		z: 3,
		up: "bottom" as const,
		also: [
			{ x: 4, y: 5, z: 6 },
			{ x: 7, y: 8, z: 9, up: "left" as const, spin: 270 as const },
		],
	};
	const part = { id: "key", name: "Key switch", variant: "", quantity: 3, owned: false, source: "", url: "", reference };
	const project: Project = { id: "keys", name: "Keys", revision: 2, parts: [part], chats: [], designs: [] };
	const saves: Project[] = [];
	t.mock.method(globalThis, "fetch", async (_url: string, request: RequestInit) => {
		saves.push(JSON.parse(request.body as string));
		return Response.json(saves[0]);
	});
	await Effect.gen(function* () {
		const play = yield* HtmlPlay.make(ProjectEditor, { edit: { action: "part", index: 0, context: { project, projects: [project], chats: [], designs: [] } } });
		yield* play.click(HtmlLocator.role("button", { name: "Remove place 2" }));
		yield* play.click(HtmlLocator.role("button", { name: "Save" }));
	}).pipe(Effect.scoped, Effect.provide(TestHost.layer()), Effect.runPromise);
	assert.deepEqual(saves[0]!.parts, [{ ...part, reference: { ...reference, also: [reference.also[1]] } }]);
});
