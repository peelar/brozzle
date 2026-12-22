import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button } from "effect/ui/kit";
import type { ClaudeSetup } from "../../src/api.ts";
import { request, wire } from "./studio.ts";

const Action = Schema.Literals(["check", "install"]);
const Result = wire<ClaudeSetup>();
const Change = UiSchema.TaggedEnum({
	Submitted: { action: Action },
	Result: { result: Result },
	Failed: { error: Schema.String },
});
const SetUp = Command.make("SetUpClaudeCode", { args: { action: Action } }, ({ action }) =>
	request<ClaudeSetup>("claude-code", { action }).pipe(
		Effect.match({ onSuccess: (result) => Change.Result({ result }), onFailure: (error) => Change.Failed({ error }) }),
	),
);

export const ClaudeCodeSetup = Html.component({
	name: "ClaudeCodeSetup",
	props: Schema.Struct({}),
	model: Schema.Struct({ result: Schema.NullOr(Result), pending: Schema.NullOr(Action), error: Schema.String }),
	message: Change,
	restore: false,
}).make({
	init: ($) => $.set({ result: null, pending: "check", error: "" }).run(SetUp.make({ action: "check" })),
	update: {
		Submitted: ($, { action }) => ($.model.pending ? $.model : $.evolve({ pending: action, error: "" }).run(SetUp.make({ action }))),
		Result: (_, { result }) => ({ result, pending: null, error: result.error ?? "" }),
		Failed: ($, { error }) => $.evolve({ pending: null, error }),
	},
	view: (h, { result, pending, error }) => {
		const missing = result?.step === "missing";
		const signIn = result?.step === "sign-in";
		const button = (action: typeof Action.Type, label: string, primary: boolean, busyLabel: string) =>
			Button(h, { onPress: Change.Submitted({ action }) })
				.class(primary ? "button" : "text-button", primary && "primary")
				.disabled(!!pending)
				.children(pending === action ? busyLabel : label);
		return h.div
			.class("step")
			.children(
				!result && pending === "check" && h.p.class("waiting").attr("role", "status").children(h.span.class("spinner"), "Checking Claude Code on this studio…"),
				error && h.p.class("note-error").attr("role", "alert").children(error),
				missing && h.p(`This studio couldn’t find Claude Code. Download from Anthropic: about ${result.downloadMB} MB.`),
				signIn && [
					h.p("Sign in to Claude Code in the studio terminal."),
					h.details.children(
						h.summary.class("text-button").children("Terminal instructions"),
						h.div
							.class("step")
							.children(
								h.p(h.strong("Mac or Linux:"), " Run ", h.code("claude auth login"), " as the studio user. If the studio is remote, connect over SSH first."),
								h.p(h.strong("Docker (Brozzle installer):"), " On the Docker host, run ", h.code("docker exec -it brozzle claude auth login"), "."),
								h.p("Open the link Claude Code shows. Paste any one-time code into the same terminal."),
							),
					),
				],
				result?.step === "connected"
					? h.p.attr("role", "status").children("Claude Code connected.")
					: (result !== null || error !== "") &&
							h.div
								.class("actions")
								.children(
									missing && button("install", "Install on this studio", true, "Installing…"),
									button("check", signIn ? "I’ve signed in" : "Check again", !missing, "Checking…"),
									(missing || result?.step === "manual") &&
										h.a
											.class("text-button")
											.attrs({ href: "https://code.claude.com/docs/en/setup", target: "_blank", rel: "noopener noreferrer" })
											.children("Manual install instructions"),
								),
			);
	},
});
