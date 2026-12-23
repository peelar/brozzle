import assert from "node:assert/strict";
import { test } from "node:test";
import { Component } from "effect/ui";
import { HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Story } from "effect/ui/testing";
import type { ChatEntry, Draft, Print } from "../../src/api.ts";
import { complain, Studio } from "../src/app.ts";
import {
	AppRoute,
	ChangeDraft,
	CheckBuild,
	ChooseAgent,
	Decide,
	draftOf,
	Message,
	ReadPairing,
	ReloadDesigns,
	ReloadPrints,
	SendMessage,
} from "../src/studio.ts";

const route = (id: string) => AppRoute.Chat({ params: { id } });
const open = (at: typeof AppRoute.Type) => {
	const story = Story.start(Studio, { route: at, undo: null })
		.resolve(ReadPairing, Component.noop)
		.loaded("setup", { connected: true, engines: {} })
		.loaded("designs", []);
	// A chat's header names its project, so a chat loads the projects too.
	return at._tag === "Chat" || at._tag === "ProjectChat" ? story.loaded("projects", []) : story;
};
const start = () => open(route("7"));

const entry = (id: string): ChatEntry => ({ id, type: "event", text: id });
const chat = (...ids: string[]) => Message.ReceivedChat({ chat: "7", update: { entries: ids.map(entry), draft: [], busy: false, queued: [] } });

/** Submits, and leaves only the message itself pending. */
const submit = (story: ReturnType<typeof start>, id: string) =>
	story.send(Message.SubmittedMessage({ id })).resolve(HtmlCommand.ScrollIntoView, { found: true });

const print: Print = {
	chat: "7",
	queueItemId: 7,
	facts: { file: "hook.3mf", printer: "P1S", minutes: 60, grams: 20, filament: "PLA", layer: "0.2 mm", plate: "Textured PEI", ignoresFilamentCheck: false },
	status: "awaiting_approval",
	note: "",
	progress: null,
};

test("a new connection replaces the history, and later updates add to it", () => {
	const story = start();
	story.send(Message.OpenedEvents()).resolve(ReloadDesigns, Component.noop).resolve(CheckBuild, Component.noop).send(chat("a", "b")).send(chat("c"));
	assert.deepEqual(
		story.model.entries?.map(({ id }) => id),
		["a", "b", "c"],
	);
	story.send(Message.LostEvents());
	assert.equal(story.model.entries?.length, 3);
	story
		.send(Message.OpenedEvents())
		.resolve(ReloadDesigns, Component.noop)
		.resolve(CheckBuild, Component.noop)
		.send(chat("a", "b", "c", "d"));
	assert.deepEqual(
		story.model.entries?.map(({ id }) => id),
		["a", "b", "c", "d"],
	);
});

test("a failed message keeps its text, files and id for the retry", () => {
	const file = new File(["solid"], "hook.stl");
	const story = start();
	story.send(Message.UpdatedText({ text: "Slice it" })).send(Message.AddedFiles({ files: [file] }));
	submit(story, "first").expectExact(SendMessage.make({ chat: "7", id: "first", text: "Slice it", files: [file], references: [], agent: {}, project: null }));
	story.resolve(SendMessage, Message.FailedSend({ from: "7", reason: "Offline" }));
	assert.equal(draftOf(story.model, "7").text, "Slice it");
	assert.deepEqual(draftOf(story.model, "7").files, [file]);
	submit(story, "second").expectExact(SendMessage.make({ chat: "7", id: "first", text: "Slice it", files: [file], references: [], agent: {}, project: null }));
	story.resolve(SendMessage, Message.SucceededSend({ from: "7", to: "7" }));
	assert.equal(draftOf(story.model, "7").text, "");
	assert.equal(draftOf(story.model, "7").messageId, null);
});

test("a failed message that was changed is a new one", () => {
	const story = start();
	story.send(Message.UpdatedText({ text: "One" }));
	submit(story, "first").resolve(SendMessage, Message.FailedSend({ from: "7", reason: "Offline" }));
	story.send(Message.UpdatedText({ text: "Two" }));
	submit(story, "second").expectExact(SendMessage.make({ chat: "7", id: "second", text: "Two", files: [], references: [], agent: {}, project: null }));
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
	story.send(Message.ReceivedAccount({ account: { signedIn: false, providers: [] } })).send(Message.UpdatedText({ text: "Slice it" }));
	story.send(Message.SubmittedMessage({ id: "first" }));
	assert.equal(story.pending.length, 0);
	assert.equal(draftOf(story.model, "7").text, "Slice it");
});

test("what comes late from the chat before is not shown in this one", () => {
	const story = start();
	story.send(Message.OpenedEvents()).resolve(ReloadDesigns, Component.noop).resolve(CheckBuild, Component.noop).send(chat("a"));
	story.send(Message.ChangedRoute({ route: route("8") }));
	assert.equal(story.model.entries, null);
	story.send(chat("b"));
	assert.equal(story.model.entries, null);
});

test("a message that fails after the chat was left is still there to send again", () => {
	const story = start();
	story.send(Message.UpdatedText({ text: "Slice it" }));
	submit(story, "first").keepPending(SendMessage);
	story.send(Message.ChangedRoute({ route: route("8") })).send(Message.UpdatedText({ text: "Something else" }));
	story.resolve(SendMessage, Message.FailedSend({ from: "7", reason: "Offline" }));
	assert.deepEqual(draftOf(story.model, "7"), { text: "Slice it", files: [], references: [], messageId: "first", sending: false, error: "Offline" });
	assert.equal(draftOf(story.model, "8").text, "Something else");
	assert.equal(draftOf(story.model, "8").error, null);
});

test("a chat that starts after the reader went elsewhere doesn't take them there", () => {
	const story = open(AppRoute.NewChat());
	story.send(Message.UpdatedText({ text: "A box" }));
	submit(story, "first").keepPending(SendMessage);
	story.send(Message.ChangedRoute({ route: route("8") }));
	story.resolve(SendMessage, Message.SucceededSend({ from: null, to: "9" }));
	assert.equal(story.model.chat, "8");
	assert.equal(story.pending.length, 0);
	assert.equal(draftOf(story.model, null).text, "");
});

const hook: Draft = { revision: 1, name: "Hook", base: null, bodies: 1, parameters: [], undo: 1, redo: 0, problems: [] };
const undo = Message.ChangedDraft({ change: { step: "back" } });

test("the open design belongs to its chat", () => {
	const story = start();
	story.send(Message.ReceivedDraft({ chat: "7", draft: hook }));
	story.send(Message.ChangedRoute({ route: AppRoute.Designs() })).send(Message.ChangedRoute({ route: AppRoute.Draft({ params: { id: "7" } }) }));
	assert.equal(story.model.openDesign, hook);
	story.send(Message.ChangedRoute({ route: route("8") }));
	assert.equal(story.model.openDesign, null);
	story.send(Message.ReceivedDraft({ chat: "7", draft: hook })).send(undo);
	assert.equal(story.model.openDesign, null);
	assert.equal(story.pending.length, 0);
});

test("a change of a design that is answered after the chat was left doesn't touch the next one", () => {
	const story = start();
	story.send(Message.ReceivedDraft({ chat: "7", draft: hook })).send(undo);
	story.expectExact(ChangeDraft.make({ request: { chat: "7", revision: 1, step: "back" } })).keepPending(ChangeDraft);
	story
		.send(Message.ChangedRoute({ route: route("8") }))
		.send(Message.ReceivedDraft({ chat: "8", draft: { ...hook, revision: 2 } }))
		.send(undo)
		.keepPending(ChangeDraft);
	story.send(Message.SettledDraft({ chat: "7", error: null }));
	assert.equal(story.model.changing, true);
	story.send(Message.SettledDraft({ chat: "8", error: null }));
	assert.equal(story.model.changing, false);
});

test("a model picked in a new chat goes with its first message, and one picked in a chat is sent at once", () => {
	const story = open(AppRoute.NewChat());
	story.send(Message.PickedAgent({ pick: { model: "gpt-6.3-astra" } })).send(Message.PickedAgent({ pick: { effort: "high" } }));
	story.send(Message.UpdatedText({ text: "Design a hook" }));
	const agent = { model: "gpt-6.3-astra", effort: "high" } as const;
	submit(story, "first").expectExact(SendMessage.make({ chat: null, id: "first", text: "Design a hook", files: [], references: [], agent, project: null }));
	story.resolve(SendMessage, Message.SucceededSend({ from: null, to: "8" }));
	assert.deepEqual(story.model.newAgent, {});

	const chat = start().send(Message.ReceivedChats({ chats: [{ id: "7", title: "Hook", at: 1, busy: false, archived: false }] }));
	chat.send(Message.PickedAgent({ pick: { effort: "low" } })).expectExact(ChooseAgent.make({ chat: "7", pick: { effort: "low" } }));
	assert.deepEqual(chat.model.chats?.[0]?.agent, { effort: "low" });
	assert.deepEqual(chat.model.newAgent, {});
});

test("a chat started on a project's page is sent with its project, and one started elsewhere with none", () => {
	const story = open(AppRoute.ProjectChat({ params: { id: "keyboard" } }));
	story.send(Message.UpdatedText({ text: "Make the keys taller" }));
	const message = { chat: null, id: "first", text: "Make the keys taller", files: [], references: [], agent: {} };
	submit(story, "first").expectExact(SendMessage.make({ ...message, project: "keyboard" }));
	story.resolve(SendMessage, Message.SucceededSend({ from: null, to: "8" }));
	const chat = start().send(Message.UpdatedText({ text: "And wider" }));
	submit(chat, "second").expectExact(SendMessage.make({ ...message, chat: "7", id: "second", text: "And wider", project: null }));
});
