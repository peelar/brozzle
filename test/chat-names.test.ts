// How chats get their names, with a scripted model.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { Chat } from "../src/api.ts";
import { createStudio, until } from "./driver.ts";

describe("a chat is named after its first message", () => {
	let studio: ReturnType<typeof createStudio>;
	beforeEach(() => void (studio = createStudio()));
	afterEach(() => studio.kill());
	const chatOf = async (name: string) => {
		const id = await studio.ask("chat", { chat: name });
		return (await studio.ask<Chat[]>("chats")).find((chat) => chat.id === id)!;
	};
	const titled = (name: string, title: string) =>
		until(`${name} is called ${title}`, async () => {
			const chat = await chatOf(name);
			return chat.title === title && chat;
		});

	it("while the agent still answers it", async () => {
		await studio.open({});
		// The agent waits for an answer that never comes.
		const form = { title: "Your drawer", fields: [{ object: "Drawer", label: "Inside width" }] };
		await studio.ask("begin", { chat: "ask", text: `use ask_dimensions ${JSON.stringify(form)}` });
		assert.equal((await titled("ask", "Named use")).busy, true);
	});

	it("after a restart that cut the naming short", async () => {
		await studio.open({ NAMING: "hang" });
		await studio.ask("say", { chat: "cut", text: "bracket for a shelf" });
		assert.equal((await chatOf("cut")).title, "cut");
		await studio.kill();
		await studio.open({});
		await titled("cut", "Named bracket");
	});

	it("again when the model gave no name", async () => {
		await studio.open({});
		await studio.ask("say", { chat: "again", text: "flaky lamp" });
		await titled("again", "Named flaky");
	});

	it("once for chats from before, but not over another title", async () => {
		await studio.open({});
		const texts = { raw: "Design a hook.\nFor the door", own: "Design a vase", put: "Design a tray" };
		const titles: Record<string, string> = {};
		for (const [chat, text] of Object.entries(texts)) {
			await studio.ask("say", { chat, text });
			await titled(chat, "Named Design");
			titles[await studio.ask<string>("chat", { chat })] = chat === "own" ? "My vase" : text.replace("\n", " ");
		}
		await studio.ask("archive", { chat: "put" });
		await studio.ask("age", { titles });
		await studio.kill();
		await studio.open({});
		await titled("raw", "Named Design");
		assert.equal((await chatOf("own")).title, "My vase");
		// An archived chat gets its name when someone writes in it.
		assert.equal((await chatOf("put")).title, "Design a tray");
		await studio.ask("say", { chat: "put", text: "Go on" });
		await titled("put", "Named Design");
	});
});
