import { Effect, Queue, Schema, Stream } from "effect";
import { Command, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button } from "effect/ui/kit";
import type { ClaudeSetup } from "../../src/api.ts";
import { request, wire } from "./studio.ts";

const Action = Schema.Literals(["check", "install", "connect", "login", "cancel", "finish"]);
const Method = Schema.Literals(["claudeai", "console", "sso"]);
const Result = wire<ClaudeSetup>();
const Change = UiSchema.TaggedEnum({
	Submitted: { action: Action, method: Schema.optional(Method) },
	Result: { action: Action, result: Result },
	Failed: { error: Schema.String },
	/** The sign-in with this ID ended without this page doing it, such as when it timed out. */
	Ended: { id: Schema.String, result: Result },
	Opened: {},
	UseCode: {},
});
const Send = Command.make(
	"SetUpClaudeCode",
	{ args: { action: Action, id: Schema.optional(Schema.String), method: Schema.optional(Method) } },
	({ action, id, method }) =>
		request<ClaudeSetup>("claude-code", { action, id, method }).pipe(
			Effect.match({ onSuccess: (result) => Change.Result({ action, result }), onFailure: (error) => Change.Failed({ error }) }),
		),
);

// The one-time code goes from an unnamed field straight to the request, never into the UI model or its history.
const SubmitCode = Mount.makeStream("SubmitClaudeCode", { args: { id: Schema.String } }, (form: HTMLFormElement, { id }) =>
	Stream.callback<typeof Change.Type>((queue) =>
		Effect.gen(function* () {
			const codes = yield* Queue.unbounded<string>();
			const controller = new AbortController();
			form.addEventListener(
				"submit",
				(event) => {
					event.preventDefault();
					const field = form.querySelector("input")!;
					const code = field.value.trim();
					field.value = "";
					if (code) Queue.offerUnsafe(codes, code);
				},
				{ signal: controller.signal },
			);
			yield* Effect.addFinalizer(() => Effect.sync(() => controller.abort()));
			while (true) {
				const code = yield* Queue.take(codes);
				Queue.offerUnsafe(queue, Change.Submitted({ action: "finish" }));
				const answer = yield* request<ClaudeSetup>("claude-code", { action: "finish", id, code }).pipe(
					Effect.match({ onSuccess: (result) => Change.Result({ action: "finish", result }), onFailure: (error) => Change.Failed({ error }) }),
				);
				Queue.offerUnsafe(queue, answer);
			}
		}),
	),
);

/** A phone stops this page while Claude is open, and may lose the connection. It asks again once it is back. */
const WatchSignIn = Mount.makeStream("WatchClaudeSignIn", { args: { id: Schema.String } }, (_: HTMLElement, { id }) =>
	Stream.fromEffect(
		Effect.gen(function* () {
			while (true) {
				yield* Effect.sleep("2 seconds");
				const result = yield* request<ClaudeSetup>("claude-code", { action: "status", id }).pipe(Effect.orElseSucceed(() => null));
				if (result && result.step !== "open") return Change.Ended({ id, result });
			}
		}),
	),
);

/** The studio installs on its own, also while this page is away. */
const WatchInstall = Mount.makeStream("WatchClaudeInstall", {}, () =>
	Stream.callback<typeof Change.Type>((queue) =>
		Effect.gen(function* () {
			while (true) {
				yield* Effect.sleep("1 second");
				const result = yield* request<ClaudeSetup>("claude-code", { action: "check" }).pipe(Effect.orElseSucceed(() => null));
				if (result) Queue.offerUnsafe(queue, Change.Result({ action: "install", result }));
			}
		}),
	),
);

/** One next step at a time: install, open Claude, paste its code. The account event replaces this once Claude Code is connected. */
export const ClaudeCodeSetup = Html.component({
	name: "ClaudeCodeSetup",
	props: Schema.Struct({}),
	model: Schema.Struct({
		result: Schema.NullOr(Result),
		pending: Schema.NullOr(Action),
		error: Schema.String,
		method: Method,
		opened: Schema.Boolean,
		/** Paste a code although Claude could return by itself, for a studio reached through a tunnel. It stays for the next try. */
		code: Schema.Boolean,
	}),
	message: Change,
	restore: false,
}).make({
	init: ($) => $.set({ result: null, pending: "check", error: "", method: "claudeai", opened: false, code: false }).run(Send.make({ action: "check" })),
	update: {
		Submitted: ($, { action, method = $.model.method }) => {
			if ($.model.pending) return $.model;
			const next = $.evolve({ pending: action, error: "", method });
			// The form sends the code itself.
			if (action === "finish") return next;
			const { result } = $.model;
			return next.run(Send.make({ action, method, ...(result?.step === "open" && { id: result.id }) }));
		},
		Result: ($, { action, result }) => {
			const before = $.model.result;
			if (result.step === "open") {
				const same = before?.step === "open" && before.id === result.id;
				return $.evolve({
					result,
					pending: null,
					// A sign-in that was already waiting when this page opened has been to Claude.
					opened: same ? $.model.opened : before === null && action === "check",
					error: result.error ?? (action === "login" ? $.model.error : action === "connect" ? "Claude Code isn’t signed in on the studio yet." : ""),
				});
			}
			// Connect leads straight to Claude, and so does a refused code, which needs a new link.
			const goOn = result.step === "sign-in" && (action === "finish" || (!result.error && (action === "install" || (action === "check" && before === null))));
			const missed = action === "connect" && result.step === "sign-in" ? "Claude Code isn’t signed in on the studio yet." : "";
			const next = $.evolve({ result, pending: goOn ? "login" : null, error: result.error ?? missed, opened: false });
			return goOn ? next.run(Send.make({ action: "login", method: $.model.method })) : next;
		},
		Failed: ($, { error }) => $.evolve({ pending: null, error }),
		Ended: ($, { id, result }) =>
			$.model.pending || $.model.result?.step !== "open" || $.model.result.id !== id ? $.model : $.evolve({ result, error: result.error ?? "", opened: false }),
		Opened: ($) => $.evolve({ opened: true, error: "" }),
		UseCode: ($) => $.evolve({ code: true, opened: false }),
	},
	view: (h, { result, pending, error, opened, code }) => {
		const disabled = !!pending;
		const alert = error && h.p.key("alert").class("note-error").attr("role", "alert").children(error);
		const waiting = (text: string) => h.p.key("waiting").class("waiting").attr("role", "status").children(h.span.class("spinner"), text);
		const button = (action: typeof Action.Type, label: string, primary = false, method?: typeof Method.Type) =>
			Button(h, { onPress: Change.Submitted({ action, method }) })
				.class(primary ? "button" : "text-button", primary && "primary")
				.disabled(disabled)
				.children(label);
		const others = () =>
			h.details
				.key("others")
				.children(
					h.summary.class("text-button").children("Other ways to sign in"),
					h.div
						.class("step")
						.children(
							h.div.class("actions").children(button("login", "Anthropic Console", false, "console"), button("login", "Single sign-on", false, "sso")),
							h.p("Or in the studio’s terminal: ", h.code("claude auth login"), ". With Docker: ", h.code("docker exec -it brozzle claude auth login"), "."),
							h.div.class("actions").children(button("connect", "I’ve signed in there")),
						),
				);
		const root = h.div.class("step");
		if (pending === "check" && !result) return root.key("check").children(waiting("Checking Claude Code…"));
		if (result?.step === "installing")
			return root
				.key("install")
				.onMount(WatchInstall())
				.children(waiting(`Installing Claude Code… ${result.percent}%`));
		if (pending === "login") return root.key("login").children(alert, waiting("Starting the sign-in…"));
		if (result?.step === "ready")
			return root
				.key("ready")
				.children(alert, h.p("This studio is signed in to Claude Code."), h.div.class("actions").children(button("connect", "Connect", true)));
		if (result?.step === "connected") return root.key("connected").children(h.p.attr("role", "status").children("Claude Code connected."));
		if (result?.step === "open") {
			const { id, url, here } = result;
			const returns = here !== undefined && !code;
			const open = h.a
				.key("open")
				.attrs({ href: returns ? here : url, target: "_blank", rel: "noopener noreferrer" })
				.on("click", Change.Opened());
			const again = open.class("text-button").children("Reopen Claude");
			const cancel = button("cancel", "Cancel");
			return root
				.key(id)
				.onMount(WatchSignIn({ id }))
				.children(
					!opened
						? [
								alert,
								h.p(returns ? "Sign in, then come back here." : "Sign in, copy the code Claude shows, then come back here."),
								h.div.class("actions").children(open.class("button primary").children("Open Claude"), cancel),
								others(),
							]
						: returns
							? [
									alert,
									waiting("Waiting for Claude…"),
									h.div.class("actions").children(again, Button(h, { onPress: Change.UseCode() }).class("text-button").children("Use a code instead"), cancel),
								]
							: h.form
									.key("code")
									.class("fields")
									.attrs({ autocomplete: "off" })
									.onMount(SubmitCode({ id }))
									.children(
										h.label.children(
											"Code from Claude",
											h.input.attrs({ type: "password", required: "", autocomplete: "off", autocapitalize: "none", spellcheck: "false", maxlength: "900" }),
										),
										alert,
										h.div.class("actions").children(
											h.button
												.class("button primary")
												.attrs({ type: "submit", disabled: disabled ? "" : undefined })
												.children(pending === "finish" ? "Connecting…" : "Connect"),
											again,
											cancel,
										),
									),
				);
		}
		if (result?.step === "sign-in")
			return root.key("sign-in").children(alert, h.div.class("actions").children(button("login", "Sign in to Claude", true)), others());
		const missing = result?.step === "missing";
		return root
			.key("prepare")
			.children(
				alert,
				missing && h.p(`Downloads ${result.downloadMB} MB from Anthropic to your studio.`),
				h.div
					.class("actions")
					.children(
						missing ? button("install", "Install Claude Code", true) : button("check", "Try again", true),
						result !== null &&
							h.a
								.class("text-button")
								.attrs({ href: "https://code.claude.com/docs/en/setup", target: "_blank", rel: "noopener noreferrer" })
								.children("Install it yourself"),
					),
			);
	},
});
