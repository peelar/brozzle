import assert from "node:assert/strict";
import { test } from "node:test";
import { Component } from "effect/ui";
import { HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Story } from "effect/ui/testing";
import type { ChatEntry, Print } from "../../src/api.ts";
import { complain, Studio } from "../src/app.ts";
import { AppRoute, Decide, Message, ReloadDesigns, ReloadPrints, SendMessage } from "../src/studio.ts";

const start = () => Story.start(Studio, { route: AppRoute.Chat() }).loaded("setup", { connected: true, printer: true, engines: {} }).loaded("designs", []);

const entry = (id: string): ChatEntry => ({ id, type: "event", text: id });
const chat = (...ids: string[]) =>
	Message.ReceivedChat({ update: { entries: ids.map(entry), draft: [], busy: false, role: "operator", queued: [] } });

/** Submits, and leaves only the message itself pending. */
const submit = (story: ReturnType<typeof start>, id: string) =>
	story.send(Message.SubmittedMessage({ id })).resolve(HtmlCommand.ScrollIntoView, { found: true });

const print: Print = {
	queueItemId: 7,
	facts: { file: "hook.3mf", printer: "P1S", minutes: 60, grams: 20, filament: "PLA", layer: "0.2 mm", plate: "Textured PEI", ignoresFilamentCheck: false },
	status: "awaiting_approval",
	note: "",
	progress: null,
};

test("a new connection replaces the history, and later updates add to it", () => {
	const story = start();
	story.send(Message.OpenedEvents()).resolve(ReloadDesigns, Component.noop).send(chat("a", "b")).send(chat("c"));
	assert.deepEqual(story.model.entries?.map(({ id }) => id), ["a", "b", "c"]);
	story.send(Message.LostEvents());
	assert.equal(story.model.entries?.length, 3);
	story.send(Message.OpenedEvents()).resolve(ReloadDesigns, Component.noop).send(chat("a", "b", "c", "d"));
	assert.deepEqual(story.model.entries?.map(({ id }) => id), ["a", "b", "c", "d"]);
});

test("a failed message keeps its text, files and id for the retry", () => {
	const file = new File(["solid"], "hook.stl");
	const story = start();
	story.send(Message.UpdatedText({ text: "Slice it" })).send(Message.AddedFiles({ files: [file] }));
	submit(story, "first").expectExact(SendMessage.make({ id: "first", text: "Slice it", files: [file] }));
	story.resolve(SendMessage, Message.FailedSend({ reason: "Offline" }));
	assert.equal(story.model.text, "Slice it");
	assert.deepEqual(story.model.files, [file]);
	submit(story, "second").expectExact(SendMessage.make({ id: "first", text: "Slice it", files: [file] }));
	story.resolve(SendMessage, Message.SucceededSend());
	assert.equal(story.model.text, "");
	assert.equal(story.model.messageId, null);
});

test("a failed message that was changed is a new one", () => {
	const story = start();
	story.send(Message.UpdatedText({ text: "One" }));
	submit(story, "first").resolve(SendMessage, Message.FailedSend({ reason: "Offline" }));
	story.send(Message.UpdatedText({ text: "Two" }));
	submit(story, "second").expectExact(SendMessage.make({ id: "second", text: "Two", files: [] }));
});

test("an approval is sent once, and again only after it failed", () => {
	const story = start();
	story.send(Message.ReceivedPrints({ prints: { 41: print } })).resolve(ReloadPrints, Component.noop);
	const tap = Message.ClickedDecision({ job: "41", allow: true });
	story.send(tap).resolve(Decide, Component.noop).send(tap);
	assert.equal(story.pending.length, 0);
	story.send(Message.FailedDecide({ job: "41", reason: "Offline" })).sent(ToastProvider, complain("Your answer didn't get through", "Offline"));
	story.send(tap).expectExact(Decide.make({ job: "41", allow: true }));
});

test("nothing is sent while the agent is signed out, and the text stays", () => {
	const story = start();
	story.send(Message.ReceivedAccount({ account: { signedIn: false } })).send(Message.UpdatedText({ text: "Slice it" }));
	story.send(Message.SubmittedMessage({ id: "first" }));
	assert.equal(story.pending.length, 0);
	assert.equal(story.model.text, "Slice it");
});
