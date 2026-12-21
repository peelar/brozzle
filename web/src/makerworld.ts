// Models from MakerWorld: the New design menu that imports one from its link, and the sign-in MakerWorld asks for
// before it lets the studio download a model. The sign-in is for those downloads only.
import { Effect, Queue, Schema, Stream } from "effect";
import { Command, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button, Dialog, Popover } from "effect/ui/kit";
import type { MakerWorldAccount, MakerWorldProfile, MakerWorldSignIn } from "../../src/api.ts";
import { attempt, request as load } from "./portal-common.ts";
import { AppRoute, request, wire } from "./studio.ts";
import { Icon } from "./ui.ts";

const PURPOSE =
	"MakerWorld lets only a signed-in Bambu Lab account download models. Brozzle uses this sign-in only to download the models you import from MakerWorld, never to print or to reach your printers through Bambu Cloud.";

const account = wire<MakerWorldAccount | null>();
/** Asked each time it is shown, since a sign-in elsewhere changes it. */
const loadAccount = <M>(loaded: (account: MakerWorldAccount | null) => M) =>
	Stream.fromEffect(
		attempt(
			async (signal) => loaded(await load<MakerWorldAccount>(signal, "/api/makerworld")),
			() => loaded(null),
		),
	);

const NewMessage = UiSchema.TaggedEnum({
	Loaded: { account },
	Menu: { open: Schema.Boolean },
	Chat: {},
	StartImport: {},
	CloseImport: {},
	Typed: { link: Schema.String },
	Submitted: {},
	Picked: { profile: Schema.Number },
	Choose: { profiles: wire<readonly MakerWorldProfile[]>() },
	Failed: { error: Schema.String },
	Imported: { design: Schema.String, version: Schema.Number },
});
const NewEvents = UiSchema.TaggedEnum({ Chat: {}, Saved: { design: Schema.String, version: Schema.Number } });
const LoadForImport = Mount.makeStream("MakerWorldImportAccount", {}, () => loadAccount((account) => NewMessage.Loaded({ account })));

const Import = Command.make("ImportMakerWorld", { args: { link: Schema.String, profile: Schema.NullOr(Schema.Number) } }, ({ link, profile }) =>
	request<{ design_id: string; version: number } | { choose: MakerWorldProfile[] }>("makerworld/import", { link, profile }).pipe(
		Effect.match({
			onSuccess: (answer) =>
				"choose" in answer ? NewMessage.Choose({ profiles: answer.choose }) : NewMessage.Imported({ design: answer.design_id, version: answer.version }),
			onFailure: (error) => NewMessage.Failed({ error }),
		}),
	),
);

/** The ways to add a design: describe it in chat, open a file, or import one from MakerWorld. */
export const NewDesign = Html.component({
	name: "NewDesign",
	props: Schema.Struct({ canOpen: Schema.Boolean }),
	model: Schema.Struct({
		menu: Schema.Boolean,
		importing: Schema.Boolean,
		account,
		link: Schema.String,
		pending: Schema.Boolean,
		error: Schema.NullOr(Schema.String),
		/** The profiles to choose from, when they hold different parts. */
		profiles: wire<readonly MakerWorldProfile[]>(),
	}),
	message: NewMessage,
	events: NewEvents,
	restore: false,
}).make({
	init: () => ({ menu: false, importing: false, account: null, link: "", pending: false, error: null, profiles: [] }),
	update: {
		Menu: ($, { open }) => $.evolve({ menu: open }),
		Chat: ($) => $.evolve({ menu: false }).emit(NewEvents.Chat()),
		StartImport: ($) => $.evolve({ menu: false, importing: true, link: "", error: null, profiles: [] }),
		CloseImport: ($) => ($.model.pending ? $.model : $.evolve({ importing: false })),
		Loaded: ($, { account }) => $.evolve({ account }),
		Typed: ($, { link }) => $.evolve({ link, error: null, profiles: [] }),
		Submitted: ($) => {
			const link = $.model.link.trim();
			if ($.model.pending) return $.model;
			if (!/makerworld\.com\/.*models\/\d+/i.test(link)) return $.evolve({ error: "Paste the address of a model’s page on makerworld.com." });
			return $.evolve({ pending: true, error: null }).run(Import.make({ link, profile: null }));
		},
		Picked: ($, { profile }) => ($.model.pending ? $.model : $.evolve({ pending: true, error: null }).run(Import.make({ link: $.model.link.trim(), profile }))),
		Choose: ($, { profiles }) => $.evolve({ pending: false, profiles }),
		// The studio says when MakerWorld wants a sign-in, also when the one it had ran out.
		Failed: ($, { error }) => $.evolve({ pending: false, error, ...(/Sign in/.test(error) && { account: { signedIn: false, account: null } }) }),
		Imported: ($, saved) => $.evolve({ pending: false, importing: false }).emit(NewEvents.Saved(saved)),
	},
	view: (h, { menu, importing, account, link, pending, error, profiles }) => {
		const alert = error && h.p.class("note-error").attr("role", "alert").children(error);
		const form = () =>
			h.form
				.class("fields")
				.attrs({ novalidate: "" })
				.on("submit", () => NewMessage.Submitted())
				.children(
					h.label.children(
						"MakerWorld link",
						h.input
							.attrs({
								type: "url",
								inputmode: "url",
								autocapitalize: "none",
								autocomplete: "off",
								spellcheck: "false",
								placeholder: "https://makerworld.com/en/models/…",
								"aria-invalid": error ? "true" : undefined,
								disabled: pending ? "" : undefined,
							})
							.value(link)
							.on("input", ({ value }) => NewMessage.Typed({ link: value })),
					),
					alert,
					pending &&
						h.p.class("waiting").attr("role", "status").children(h.span.class("spinner"), "Downloading and opening the model. This can take a minute."),
					h.div.class("actions").children(
						h.button
							.class("button primary")
							.attrs({ type: "submit", disabled: pending ? "" : undefined })
							.children(pending ? "Importing…" : "Import"),
						h.button
							.class("button")
							.attrs({ type: "button", disabled: pending ? "" : undefined })
							.on("click", NewMessage.CloseImport())
							.children("Cancel"),
					),
					account?.account && h.p.class("meta").children(`Downloads with the MakerWorld sign-in of ${account.account}.`),
				);
		const choose = () => [
			h.p("Its print profiles hold different things. Choose the one to import."),
			h.div
				.class("makerworld-profiles")
				.attr("role", "group")
				.attr("aria-label", "Print profiles")
				.children(
					profiles.map((profile) =>
						h.button
							.key(String(profile.id))
							.class("button", "printer-target")
							.attrs({ type: "button", disabled: pending ? "" : undefined })
							.on("click", NewMessage.Picked({ profile: profile.id }))
							.children(
								h.span
									.class("job-link-text")
									.children(
										h.strong(profile.title || "Untitled profile"),
										h.span
											.class("meta")
											.children(
												profile.settings
													? `For your ${profile.printer}, with its print settings`
													: `${profile.default ? "The creator’s default" : "A profile"}${profile.printer ? ` for ${profile.printer}` : ""}, the shape only`,
											),
									),
								Icon(h, "next"),
							),
					),
				),
			alert,
			pending && h.p.class("waiting").attr("role", "status").children(h.span.class("spinner"), "Downloading and opening the model. This can take a minute."),
			h.div.class("actions").children(
				h.button
					.class("button")
					.attrs({ type: "button", disabled: pending ? "" : undefined })
					.on("click", NewMessage.CloseImport())
					.children("Cancel"),
			),
		];
		const signInFirst = () => [
			h.p(PURPOSE),
			alert,
			h.div
				.class("actions")
				.children(
					h.a.class("button primary").attr("href", AppRoute.Printer.href()).on("click", NewMessage.CloseImport()).children("Sign in to MakerWorld"),
					h.button.class("button").attr("type", "button").on("click", NewMessage.CloseImport()).children("Cancel"),
				),
		];
		return h.div.class("new-design-menu").children(
			Popover(h, {
				props: { open: menu, align: "end", sideOffset: 4 },
				onEmit: {
					RequestedOpen: () => NewMessage.Menu({ open: true }),
					RequestedClose: () => NewMessage.Menu({ open: false }),
					Settled: () => undefined,
				},
				view: (popup) =>
					h.div.children(
						popup
							.trigger({ element: h.button.class("button bar-action").attrs({ "aria-label": "New design", title: "New design" }) })
							.children(Icon(h, "plus"), h.span.class("bar-action-label").children("New design")),
						popup.portal(h.div)?.children(
							popup.positioner(h.div).children(
								popup.popup(h.div.class("design-actions")).children(
									popup.title(h.h2.class("hidden")).children("New design"),
									Button(h, { onPress: NewMessage.Chat() }).class("design-action").children(Icon(h, "chat"), "Describe it in chat"),
									h.props.canOpen &&
										h.a
											.class("design-action")
											.attr("href", AppRoute.Open.href())
											.on("click", NewMessage.Menu({ open: false }))
											.children(Icon(h, "open"), "Open a file"),
									Button(h, { onPress: NewMessage.StartImport() }).class("design-action").children(Icon(h, "download"), "Import from MakerWorld"),
								),
							),
						),
					),
			}),
			Dialog(h, {
				key: "makerworld",
				props: { open: importing },
				onEmit: {
					RequestedOpen: () => NewMessage.StartImport(),
					RequestedClose: () => NewMessage.CloseImport(),
					Settled: () => undefined,
				},
				view: (dialog) =>
					dialog
						.portal(h.div)
						?.children(
							dialog.backdrop(h.div.class("backdrop")),
							dialog
								.viewport(h.div.class("viewport"))
								.children(
									dialog
										.popup(h.div.class("popup", "makerworld-popup").onMount(LoadForImport()))
										.children(
											dialog.title(h.h2.class("tag")).children("Import from MakerWorld"),
											account?.signedIn === false
												? signInFirst()
												: profiles.length
													? choose()
													: [
															dialog
																.description(h.p)
																.children(
																	"Paste the link to a model. Brozzle takes the creator’s print profile for your printer when there is one, and keeps the creator and license with the design. Nothing prints until you approve it.",
																),
															form(),
														],
										),
								),
						) ?? h.div.class("hidden"),
			}),
		);
	},
});

const PanelMessage = UiSchema.TaggedEnum({
	Loaded: { account },
	Begin: {},
	Cancel: {},
	Checking: {},
	Failed: { error: Schema.String },
	Asked: { code: Schema.Literals(["email", "app"]) },
	SignedIn: { account: Schema.String },
	SignOut: {},
});
const Step = Schema.Literals(["idle", "form", "email", "app"]);
const LoadForPanel = Mount.makeStream("MakerWorldAccount", {}, () => loadAccount((account) => PanelMessage.Loaded({ account })));

// The password and code go from unnamed fields straight to the request. Only the outcome becomes a message.
const Submit = Mount.makeStream("SubmitMakerWorld", { args: { step: Step } }, (form: HTMLFormElement, { step }) =>
	Stream.callback<typeof PanelMessage.Type>((queue) =>
		Effect.gen(function* () {
			const controller = new AbortController();
			const { signal } = controller;
			const send = (message: typeof PanelMessage.Type) => Queue.offerUnsafe(queue, message);
			let busy = false;
			form.addEventListener(
				"submit",
				async (event) => {
					event.preventDefault();
					if (busy) return;
					if (!window.isSecureContext) return send(PanelMessage.Failed({ error: "Open the studio over HTTPS or on localhost to sign in." }));
					const fields = form.querySelectorAll("input");
					const body = step === "form" ? { account: fields[0]!.value.trim(), password: fields[1]!.value } : { code: fields[0]!.value.trim() };
					fields[step === "form" ? 1 : 0]!.value = "";
					busy = true;
					send(PanelMessage.Checking());
					try {
						const response = await fetch("/api/makerworld/sign-in", {
							method: "POST",
							headers: { "Content-Type": "application/json" },
							body: JSON.stringify(body),
							redirect: "error",
							signal,
						});
						const result = (await response.json()) as MakerWorldSignIn & { error?: string };
						if (signal.aborted) return;
						if (!response.ok || result.error) send(PanelMessage.Failed({ error: result.error || "Couldn’t sign in to MakerWorld. Try again." }));
						else send(result.done ? PanelMessage.SignedIn({ account: result.account }) : PanelMessage.Asked({ code: result.code }));
					} catch {
						if (!signal.aborted) send(PanelMessage.Failed({ error: "Couldn’t reach the studio. Try again." }));
					} finally {
						busy = false;
					}
				},
				{ signal },
			);
			yield* Effect.addFinalizer(() => Effect.sync(() => controller.abort()));
		}),
	),
);

const SignOut = Command.make("SignOutMakerWorld", {}, () =>
	request("makerworld/sign-out", {}).pipe(
		Effect.match({
			onSuccess: () => PanelMessage.Loaded({ account: { signedIn: false, account: null } }),
			onFailure: (error) => PanelMessage.Failed({ error }),
		}),
	),
);

/** The MakerWorld section of Settings → Printer. */
export const MakerWorldPanel = Html.component({
	name: "MakerWorldPanel",
	props: Schema.Struct({}),
	model: Schema.Struct({ account, step: Step, pending: Schema.Boolean, error: Schema.String, email: Schema.String }),
	message: PanelMessage,
	restore: false,
}).make({
	init: () => ({ account: null, step: "idle" as const, pending: false, error: "", email: "" }),
	update: {
		Loaded: ($, { account }) => $.evolve({ account }),
		Begin: ($) => $.evolve({ step: "form", error: "" }),
		Cancel: ($) => $.evolve({ step: "idle", error: "", pending: false }),
		Checking: ($) => $.evolve({ pending: true, error: "" }),
		Failed: ($, { error }) => $.evolve({ pending: false, error }),
		Asked: ($, { code }) => $.evolve({ pending: false, step: code }),
		SignedIn: ($, { account }) => $.evolve({ pending: false, step: "idle", account: { signedIn: true, account } }),
		SignOut: ($) => $.evolve({ error: "" }).run(SignOut.make({})),
	},
	view: (h, { account, step, pending, error }) => {
		const disabled = pending ? "" : undefined;
		const alert = error && h.p.class("note-error").attr("role", "alert").children(error);
		const actions = (label: string) =>
			h.div.class("actions").children(
				h.button
					.class("button primary")
					.attrs({ type: "submit", disabled })
					.children(pending ? "Signing in…" : label),
				h.button.class("button").attrs({ type: "button", disabled }).on("click", PanelMessage.Cancel()).children("Cancel"),
			);
		const form = () =>
			h.form
				.key(step)
				.class("step fields")
				.onMount(Submit({ step }))
				.children(
					step === "form"
						? [
								h.label.children(
									"Bambu Lab email",
									h.input.attrs({ type: "email", required: "", autocomplete: "username", autocapitalize: "none", spellcheck: "false", maxlength: "200" }),
								),
								h.label.children("Password", h.input.attrs({ type: "password", autocomplete: "current-password", maxlength: "200" })),
								h.p.class("meta").children("The studio saves your sign-in, never your password."),
								h.p.class("meta").children("Signed up with Google or Apple? Leave the password empty, and Bambu Lab emails you a code."),
							]
						: [
								h.p(step === "email" ? "Enter the code Bambu Lab emailed to you." : "Enter the code from your authenticator app."),
								h.label.children(
									"Code",
									h.input.attrs({ required: "", inputmode: "numeric", autocomplete: "one-time-code", pattern: "[0-9]{4,8}", maxlength: "8" }),
								),
							],
					alert,
					actions(step === "form" ? "Sign in" : "Confirm"),
				);
		return h.section
			.attrs({ "aria-labelledby": "makerworld", "aria-busy": account ? undefined : "true" })
			.onMount(LoadForPanel())
			.children(
				h.header(
					h.h2.attr("id", "makerworld").children("MakerWorld"),
					account?.signedIn && h.span.class("sticker").attr("data-state", "ready").children("Signed in"),
				),
				h.p(
					"Import models into Designs or chat. Brozzle uses your Bambu Lab sign-in only for downloads, never to print or connect to printers through Bambu Cloud.",
				),
				account?.signedIn && h.p.class("meta").children(`Signed in as ${account.account}.`),
				account?.signedIn
					? h.div.class("actions").children(Button(h, { onPress: PanelMessage.SignOut() }).class("text-button").children(Icon(h, "signout"), "Sign out"), alert)
					: step === "idle"
						? h.div
								.class("actions")
								.children(h.button.class("button").attr("type", "button").on("click", PanelMessage.Begin()).children("Sign in to MakerWorld"), alert)
						: form(),
			);
	},
});
