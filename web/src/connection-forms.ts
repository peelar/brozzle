import { Effect, Queue, Schema, Stream } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { IconButton } from "./ui.ts";

const Path = Schema.Literals(["printer-setup/connect", "token", "sign-in/finish"]);
const Change = UiSchema.TaggedEnum({
	Begin: {},
	Cancel: {},
	Checking: {},
	Retry: { error: Schema.String },
	Failed: { error: Schema.String },
	Saved: { name: Schema.String },
});

// Credentials go directly from unnamed fields to the request. Only the outcome enters Effect UI's message history.
const Submit = Mount.makeStream(
	"SubmitConnection",
	{ args: { path: Path, provider: Schema.optional(Schema.String) } },
	(form: HTMLFormElement, { path, provider }) =>
		Stream.callback<typeof Change.Type>((queue) =>
			Effect.gen(function* () {
				const controller = new AbortController();
				const { signal } = controller;
				let busy = false;
				const send = (change: typeof Change.Type) => Queue.offerUnsafe(queue, change);
				form.addEventListener(
					"submit",
					async (event) => {
						event.preventDefault();
						if (busy) return;
						if (path === "token" && !window.isSecureContext) {
							send(Change.Retry({ error: "Open the studio over HTTPS or on localhost to use an API key." }));
							return;
						}
						const fields = form.querySelectorAll("input");
						const body = JSON.stringify(
							path === "printer-setup/connect"
								? { host: fields[0].value.trim(), code: fields[1].value, name: fields[2].value.trim() }
								: path === "token"
									? { key: fields[0].value.trim(), ...(provider && { provider }) }
									: { address: fields[0].value, ...(provider && { provider }) },
						);
						fields[path === "printer-setup/connect" ? 1 : 0].value = "";
						busy = true;
						send(Change.Checking());
						try {
							const response = await fetch(`/api/${path}`, {
								method: "POST",
								headers: { "Content-Type": "application/json" },
								body,
								redirect: "error",
								signal,
							});
							const result = await response.json();
							if (signal.aborted) return;
							if (!response.ok || result.error) {
								const fallback =
									path === "token"
										? "Couldn’t save the API key."
										: path === "sign-in/finish"
											? "Couldn’t finish the sign-in."
											: "Couldn’t save the printer. Try again.";
								send(Change.Failed({ error: result.error || fallback }));
							} else if (result.problem) send(Change.Retry({ error: result.problem }));
							else {
								// The studio accepted the address. The account event ends the flow, not this response.
								if (path === "sign-in/finish") return;
								if (path === "token") form.closest("details")?.removeAttribute("open");
								send(Change.Saved({ name: result.name ?? "" }));
							}
						} catch {
							if (!signal.aborted)
								send(
									Change.Failed({
										error:
											path === "printer-setup/connect"
												? "Couldn’t reach the studio. Check your connection and try again."
												: "Couldn’t reach the studio. Try again.",
									}),
								);
						}
						busy = false;
					},
					{ signal },
				);
				yield* Effect.addFinalizer(() => Effect.sync(() => controller.abort()));
			}),
		),
);

const idle = { pending: false, error: "", name: "", editing: false };
export const ConnectionForm = Html.component({
	name: "ConnectionForm",
	props: Schema.Struct({
		path: Path,
		provider: Schema.optional(Schema.String),
		settings: Schema.optional(Schema.Literals(["loading", "empty", "configured"])),
	}),
	slots: ["refresh", "summary"],
	message: Change,
	model: Schema.Struct({ pending: Schema.Boolean, error: Schema.String, name: Schema.String, editing: Schema.Boolean }),
	restore: false,
}).make({
	init: () => idle,
	update: {
		Begin: () => (window.isSecureContext ? { ...idle, editing: true } : { ...idle, error: "Open the studio over HTTPS or on localhost to connect a printer." }),
		Cancel: () => idle,
		Checking: ($) => $.evolve({ pending: true, error: "" }),
		Retry: ($, { error }) => $.evolve({ pending: false, error }),
		Failed: (_, { error }) => ({ ...idle, error }),
		Saved: (_, { name }) => ({ ...idle, name }),
	},
	view: (h, { editing, pending, error, name }) => {
		const { path, provider, settings } = h.props;
		const alert = h.p.class("note-error").attr("role", "alert").children(error);
		const disabled = pending ? "" : undefined;
		const form = h.form.attrs({ autocomplete: "off" }).onMount(Submit({ path, provider }));
		if (path === "sign-in/finish")
			return form
				.class("fields finish-sign-in")
				.attr("novalidate", "")
				.children(
					h.label.children(
						"Address of the last page",
						h.input.attrs({ type: "text", inputmode: "url", autocapitalize: "none", spellcheck: "false", placeholder: "http://127.0.0.1:…", disabled }),
					),
					alert,
					h.div
						.class("fields")
						.attr("aria-live", "polite")
						.children(
							h.button
								.class("button")
								.attrs({ type: "submit", disabled })
								.children(pending ? "Connecting…" : "Finish sign-in"),
						),
				);
		if (path === "token")
			return form.class("fields").children(
				h.label.children("API key", h.input.attrs({ type: "password", required: "", autocomplete: "off", maxlength: "900" })),
				alert,
				h.button
					.class("button primary")
					.attrs({ type: "submit", disabled })
					.children(pending ? "Checking…" : "Check and save"),
			);
		const configured = settings === "configured";
		const root = h.div.class("step printer-setup");
		const formOrButton = !editing
			? root.children(
					error && alert,
					name && h.p.attr("role", "status").children(name + " connected."),
					!configured &&
						h.button
							.class("button", !name && "primary")
							.attr("type", "button")
							.on("click", Change.Begin())
							.children(name ? "Connect another printer" : "Connect printer"),
				)
			: root.children(
					form.class("step fields").children(
						h.p("Only your studio server saves the access code."),
						h.label.children(
							"Printer IP address",
							h.input.attrs({ required: "", inputmode: "url", autocapitalize: "off", spellcheck: "false", maxlength: "15", placeholder: "192.168.1.25" }),
						),
						h.label.children(
							"Access code",
							h.input.attrs({
								type: "password",
								required: "",
								autocomplete: "off",
								minlength: "8",
								maxlength: "8",
								pattern: "[a-zA-Z0-9]{8}",
								placeholder: "8 letters or digits",
							}),
						),
						h.label.children("Printer name (optional)", h.input.attrs({ maxlength: "48", placeholder: "Workshop" })),
						error && alert,
						h.div
							.key("actions")
							.class("actions")
							.children(
								h.button
									.class("button primary")
									.attrs({ type: "submit", disabled })
									.children(pending ? "Checking printer…" : "Check and save"),
								h.button.class("button").attrs({ type: "button", disabled }).on("click", Change.Cancel()).children("Cancel"),
							),
					),
				);
		return settings
			? h.div
					.class("step printer-settings")
					.children(
						h.header(
							h.h2.attr("id", "printer").children("Printer"),
							h.span.class("gap"),
							h.slots.refresh,
							configured &&
								IconButton(h, { icon: "plus", label: "Add printer", onPress: editing ? Change.Cancel() : Change.Begin(), disabled: pending }).attr(
									"aria-expanded",
									editing ? "true" : "false",
								),
						),
						h.slots.summary,
						settings !== "loading" && (!configured || editing || error || name) && formOrButton,
					)
			: formOrButton;
	},
});
