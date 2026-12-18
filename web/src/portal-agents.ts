import { Effect, Schedule, Schema, Stream } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { attempt, date, notice, request, submit, wire } from "./portal-common.ts";

type Key = { id: string; name: string; permissions?: { studio?: string[] }; expiresAt?: string; lastRequest?: string };
type Draft = { id: string; revision: number; name: string; agent: string; base?: { id: string; version: number } };
const KeyForm = Schema.Struct({ name: Schema.String, days: Schema.String, workspace: Schema.Boolean, print: Schema.Boolean });
const Message = UiSchema.TaggedEnum({
	Loaded: { keys: wire<Key[]>() },
	Drafts: { drafts: wire<Draft[]>() },
	Create: { form: KeyForm },
	Created: {},
	Revoke: { id: Schema.String },
	Done: {},
	Copy: { client: Schema.NullOr(Schema.String) },
	Test: {},
	Status: { text: Schema.String },
	Failed: { reason: Schema.String },
});
const Keys = Command.make("AgentKeys", { args: { revoke: Schema.NullOr(Schema.String) } }, ({ revoke }) =>
	attempt(async (signal) => {
		if (revoke) await request(signal, "/access/remove-key", { id: revoke });
		const { keys } = await request<{ keys: Key[] }>(signal, "/settings");
		return Message.Loaded({ keys });
	}, Message.Failed),
);
// A restarting workspace may drop a poll. Stop polling when the previews leave the page.
const Previews = Mount.makeStream("AgentPreviews", {}, () =>
	Stream.fromEffect(
		attempt(
			async (signal) => Message.Drafts({ drafts: await request<Draft[]>(signal, "/api/agent-drafts") }),
			() => Component.noop,
		),
	).pipe(Stream.repeat(Schedule.spaced(4000))),
);

function keyAccess(key: Key) {
	const permissions = key.permissions?.studio ?? [];
	return ["Design", permissions.includes("workspace") && "Projects, checks and remixes", permissions.includes("print") && "Print requests"]
		.filter(Boolean)
		.join(" · ");
}

export function Agents() {
	const url = location.origin + "/mcp";
	const config: Record<string, string> = {
		Codex: `codex mcp add brozzle --url ${url} --bearer-token-env-var BROZZLE_MCP_TOKEN`,
		"Claude Code": `claude mcp add --transport http brozzle ${url} --header "Authorization: Bearer $BROZZLE_MCP_TOKEN"`,
		OpenCode: JSON.stringify({ mcp: { brozzle: { type: "remote", url, headers: { Authorization: "Bearer {env:BROZZLE_MCP_TOKEN}" } } } }, null, 2),
		Cursor: JSON.stringify({ mcpServers: { brozzle: { url, headers: { Authorization: "Bearer ${env:BROZZLE_MCP_TOKEN}" } } } }, null, 2),
		"Other clients": `Streamable HTTP\n${url}\nAuthorization: Bearer <your key>`,
	};
	// This instance alone can display, copy or test its newly issued key. No message carries it.
	let secret = "";
	const Create = Command.make("CreateAgentKey", { args: { form: KeyForm } }, ({ form }) =>
		attempt(async (signal) => {
			secret = (await request<{ key: string }>(signal, "/access/key", form)).key;
			return Message.Created();
		}, Message.Failed),
	);
	const Copy = Command.make("CopyAgentSetup", { args: { client: Schema.NullOr(Schema.String) } }, ({ client }) =>
		attempt(async () => {
			await navigator.clipboard.writeText(client ? config[client] : secret);
			return Message.Status({ text: "Copied" });
		}, Message.Failed),
	);
	const Test = Command.make("TestAgent", {}, () =>
		attempt(async (signal) => {
			const answer = await fetch("/mcp", {
				signal,
				method: "POST",
				headers: { authorization: "Bearer " + secret, accept: "application/json, text/event-stream", "content-type": "application/json" },
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
			});
			const { result } = await answer.json();
			if (!result?.tools) throw Error("Connection failed. Check your key and studio address.");
			return Message.Status({ text: "Connected · " + result.tools.map((t: { name: string }) => t.name).join(", ") });
		}, Message.Failed),
	);
	const Show = Mount.make("ShowAgentKey", {}, (node: HTMLPreElement) =>
		Effect.gen(function* () {
			node.textContent = secret;
			yield* Effect.addFinalizer(() =>
				Effect.sync(() => {
					node.textContent = secret = "";
				}),
			);
			return yield* Effect.never;
		}),
	);
	return Html.component({
		name: "AgentKeys",
		message: Message,
		restore: false,
		model: Schema.Struct({ keys: Schema.NullOr(wire<Key[]>()), drafts: wire<Draft[]>(), setup: Schema.Boolean, busy: Schema.Boolean, status: Schema.String }),
	}).make({
		init: ($) => $.set({ keys: null, drafts: [], setup: false, busy: false, status: "" }).run(Keys.make({ revoke: null })),
		update: {
			Loaded: ($, { keys }) => $.evolve({ keys, busy: false }),
			Drafts: ($, { drafts }) => $.evolve({ drafts }),
			Create: ($, { form }) => ($.model.busy ? $.model : $.evolve({ busy: true, status: "" }).run(Create.make({ form }))),
			Created: ($) => $.evolve({ setup: true, busy: false, drafts: [] }),
			Revoke: ($, { id }) => ($.model.busy ? $.model : $.evolve({ busy: true, status: "" }).run(Keys.make({ revoke: id }))),
			Done: ($) => $.evolve({ setup: false, busy: true, status: "" }).run(Keys.make({ revoke: null })),
			Copy: ($, { client }) => $.evolve({ busy: true, status: "" }).run(Copy.make({ client })),
			Test: ($) => $.evolve({ busy: true, status: "" }).run(Test.make()),
			Status: ($, { text }) => $.evolve({ busy: false, status: text }),
			Failed: ($, { reason }) => $.evolve({ busy: false, status: reason }),
		},
		view: (h, { setup, keys, drafts, busy, status }) => {
			const button = (label: string, message: typeof Message.Type, level = "button") =>
				h.button.class(level).disabled(busy).on("click", message).children(label);
			if (setup)
				return h.div.key("setup").children(
					notice(h, status),
					h.h1("Connect your agent"),
					h.section.children(
						h.h2("Save this key now"),
						h.p("You’ll only see it once. Set BROZZLE_MCP_TOKEN in your client environment. Keep it out of chat and source control."),
						h.pre.attr("id", "secret").onMount(Show()),
						h.div.class("actions").children(button("Copy key", Message.Copy({ client: null }), "button primary"), button("Test connection", Message.Test())),
					),
					h.section.children(
						h.h2("Client setup"),
						Object.entries(config).map(([client, text], i) =>
							h.details
								.key(client)
								.attr("open", i ? undefined : "")
								.children(h.summary(client), h.pre(text), button("Copy instructions", Message.Copy({ client }))),
						),
						h.div.class("actions").children(button("Done", Message.Done())),
					),
				);
			if (!keys) return notice(h, status);
			return h.div.key("keys").children(
				notice(h, status),
				h.p("Connect an external client like Codex or Claude Code over MCP. Built-in chat doesn’t need an agent key."),
				h.section.children(
					h.h2("Connect an agent"),
					h.form
						.attr("id", "key")
						.on("submit", ({ fields }) =>
							Message.Create({
								form: {
									name: fields.name,
									days: fields.days,
									workspace: fields.workspace === "on",
									print: fields.print === "on",
								},
							}),
						)
						.children(
							h.label.children("Agent name", h.input.attrs({ required: "", type: "text", name: "name", placeholder: "Codex · Laptop", maxlength: "32" })),
							h.label.children(
								"Expires",
								h.select.attr("name", "days").children(
									[
										["30", "In 30 days"],
										["1", "In 24 hours"],
										["90", "In 90 days"],
										["0", "Never"],
									].map(([value, label]) => h.option.attr("value", value).children(label)),
								),
							),
							h.label.children(h.input.attrs({ name: "workspace", type: "checkbox" }), " Allow projects, assembly checks, fit tests and remixes"),
							h.label.children(h.input.attrs({ name: "print", type: "checkbox", checked: "" }), " Allow printer status and held jobs"),
							submit(h, "Create key", busy),
						),
				),
				h.div
					.attr("id", "drafts")
					.onMount(Previews())
					.children(
						drafts.map((d) =>
							h.section
								.key(d.id)
								.children(
									h.small(d.agent),
									h.h2(d.name),
									h.img.class("preview").attrs({ alt: "Current model", src: `/api/draft/${d.id}/${d.revision}/preview.png` }),
									d.base ? h.a.class("button").attr("href", `/designs/${d.base.id}?v=${d.base.version}`).children("See saved version") : "Work in progress",
								),
						),
					),
				h.section.children(
					h.h2("Agent keys"),
					keys.length
						? keys.map((k) =>
								h.div
									.key(k.id)
									.class("row")
									.children(
										h.span.children(
											h.strong(k.name),
											h.br,
											keyAccess(k),
											h.br,
											h.small.children(
												k.lastRequest ? "Last used " + date(k.lastRequest) : "Never used",
												" · ",
												k.expiresAt ? "Expires " + date(k.expiresAt) : "No expiry",
											),
										),
										button("Revoke", Message.Revoke({ id: k.id }), "text-button danger"),
									),
							)
						: "No agents connected yet.",
				),
			);
		},
	});
}
