import { Effect, Layer, Schema } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";
import type { Print } from "../../src/api.ts";
import { type Access, attempt, codeField, credentials, notice, password, request, submit, wire } from "./portal-common.ts";

const channel = new BroadcastChannel("brozzle-session");
channel.onmessage = () => location.reload();
window.addEventListener("pageshow", (event) => {
	if (event.persisted) location.reload();
});
const next = new URLSearchParams(location.search).get("next") || "/";
const target = next.startsWith("/") && URL.parse(next, location.origin)?.origin === location.origin ? next : "/";
function changed(to: string) {
	channel.postMessage("changed");
	location.replace(to);
}

const path = location.pathname;
const id = path.split("/")[2];
const base = "/shared/" + id;
type Review = Print & { picture?: string };
type Shared = { name: string } & (
	| { kind: "version"; version: number; size: number[]; parameters: { name: string; expression?: string; value: string | number; model?: boolean }[] }
	| { kind: "design"; design: string; versions: { number: number; size: number[] }[] }
	| {
			kind: "project";
			designs: { design: string; name: string; version: number; size: number[] }[];
			parts: { name: string; variant?: string; url?: string; quantity: number }[];
	  }
);
const Mode = Schema.Literals(["login", "signup", "forgot", "reset"]);
const State = Schema.Struct({
	me: Schema.NullOr(wire<Access>()),
	mode: Mode,
	requested: Schema.Boolean,
	shared: Schema.NullOr(wire<Shared>()),
	review: Schema.NullOr(wire<Review>()),
	busy: Schema.Boolean,
	decided: Schema.Boolean,
	error: Schema.String,
});
const Message = UiSchema.TaggedEnum({
	Opened: { me: wire<Access>(), mode: Mode, error: Schema.String },
	Switched: { mode: Mode },
	Submitted: {},
	RequestedCode: {},
	Shared: { item: wire<Shared>() },
	Save: { url: Schema.String },
	Reviewed: { card: wire<Review>() },
	Decide: { allow: Schema.Boolean },
	Decided: {},
	Failed: { reason: Schema.String },
});

// Consume the fragment once. Only the invitation input and the redemption request receive the codes.
let invitation: string | null;
const Invite = Mount.make("Invitation", {}, (input: HTMLInputElement) =>
	Effect.sync(() => {
		input.value = invitation ?? "";
		invitation = null;
		return Component.noop;
	}),
);
const Open = Command.make("OpenPortal", {}, () =>
	attempt(async (signal) => {
		const me = await request<Access>(signal, "/access");
		let error = "";
		if (path === "/login") {
			const given = new URLSearchParams(location.hash.slice(1));
			invitation = given.get("invite");
			const code = given.get("code");
			if (invitation || code) history.replaceState(null, "", path + location.search);
			if (me.workspace) location.replace(target);
			else if (code) {
				try {
					await request(signal, "/access/use-code", { code });
					changed(target);
				} catch (cause) {
					error = (cause as Error).message;
				}
			}
		}
		return Message.Opened({ me, mode: invitation ? "signup" : "login", error });
	}, Message.Failed),
);
const Authenticate = Command.make("Authenticate", { args: { mode: Mode } }, ({ mode }) =>
	attempt(async (signal) => {
		await request(signal, "/access/" + mode, credentials(document, mode));
		if (mode === "forgot") return Message.RequestedCode();
		changed(mode === "reset" ? "/login" : target);
		return Component.noop;
	}, Message.Failed),
);
const Share = Command.make("ReadShare", {}, () => attempt(async (signal) => Message.Shared({ item: await request<Shared>(signal, base) }), Message.Failed));
const Save = Command.make("SaveSharedDesign", { args: { url: Schema.String } }, ({ url }) =>
	attempt(async (signal) => {
		const share = await request<{ name: string; kind: string; design: unknown }>(signal, url + "/source.json");
		const result = await request<{ design: string }>(signal, "/api/designs", {
			name: share.name,
			kind: share.kind,
			source: share.design,
			design: null,
			base: null,
			note: "Shared copy",
			request: crypto.randomUUID(),
		});
		location.assign("/designs/" + result.design);
		return Component.noop;
	}, Message.Failed),
);
const ReadPrint = Command.make("ReadPrint", { args: { wait: Schema.Boolean } }, ({ wait }) =>
	attempt(async (signal) => Message.Reviewed({ card: await request<Review>(signal, "/api/prints/" + id) }), Message.Failed).pipe(Effect.delay(wait ? 3000 : 0)),
);
const Decide = Command.make("ReviewDecision", { args: { allow: Schema.Boolean } }, ({ allow }) =>
	attempt(async (signal) => {
		await request(signal, "/api/decisions", { job: id, allow });
		return Message.Decided();
	}, Message.Failed),
);
const Reload = Command.make("ReloadReview", {}, () => Effect.sync(() => location.reload()).pipe(Effect.delay(800)));

type H = Html.H<typeof Message.Type>;
function login(h: H, me: Access, { mode, requested, busy }: typeof State.Type) {
	if (mode === "login" && !me.passwords) {
		const onMac = ["127.0.0.1", "localhost"].includes(location.hostname);
		return h.section.children(
			h.h1("Connect this browser"),
			h.p.children(
				...(onMac
					? ["In Brozzle on your Mac, choose ", h.strong("Studio → Open Page in Browser"), "."]
					: ["On a device that is signed in, choose ", h.strong("Connect a device"), ". Scan the code with a phone, or copy the link for another computer."]),
			),
			// A studio on a computer of its own makes a link too, where it runs.
			!onMac &&
				h.p.children(
					"Nothing signed in yet? ",
					h.a
						.attrs({ href: "https://github.com/peelar/brozzle/blob/main/docs/server.md#sign-in", target: "_blank", rel: "noopener noreferrer" })
						.children("Make a sign-in link"),
					" on the computer that runs the studio.",
				),
		);
	}
	const switchTo = (mode: typeof Mode.Type, label: string) =>
		h.button.attr("type", "button").disabled(busy).on("click", Message.Switched({ mode })).children(label);
	const email = h.label.key("email").children("Email", h.input.attrs({ name: "email", required: "", type: "email", autocomplete: "username" }));
	const [title, hint, label] = {
		login: ["Welcome back", "Sign in to your private Brozzle workspace.", "Sign in"],
		signup: [
			"Create your studio",
			me.mail
				? "We’ll email you a code. Enter it in Settings to enable password recovery."
				: "Create your private workspace. You can connect AI and a printer next.",
			"Create account",
		],
		forgot: ["Forgot password?", "Enter your studio email to request a recovery code.", "Send recovery code"],
		reset: [
			"Reset password",
			requested
				? "If you verified this email in Brozzle, check your inbox for a code. Otherwise, ask your studio host for one."
				: me.mail
					? "Enter the code from your email or studio host."
					: "Ask your studio host for a single-use recovery code.",
			"Save password",
		],
	}[mode];
	return h.section.children(
		h.h1(title),
		h.p(hint),
		// Keep the email field when moving to recovery, but never reuse a password field across modes.
		h.form
			.key(mode === "forgot" ? "login" : mode)
			.attr("id", mode)
			.on("submit", Message.Submitted())
			.children(
				mode === "signup" && h.label.children("Name", h.input.attrs({ name: "name", type: "text", required: "" })),
				mode === "reset" ? codeField(h, "Recovery code") : email,
				mode === "login" && h.label.children("Password", h.input.attrs({ type: "password", name: "password", required: "", autocomplete: "current-password" })),
				(mode === "signup" || mode === "reset") && password(h),
				mode === "signup" && !me.open && h.label.children("Invitation code", h.input.attrs({ name: "code", type: "text", required: "" }).onMount(Invite())),
				mode === "login" ? h.div.class("actions").children(submit(h, label, busy), switchTo("signup", "Sign up")) : submit(h, label, busy),
			),
		mode === "login" && switchTo(me.mail ? "forgot" : "reset", "Forgot password?").class("text-button"),
		mode !== "login" &&
			h.div
				.class("actions")
				.children(
					mode === "forgot" && switchTo("reset", "I have a code"),
					mode === "reset" && me.mail && switchTo("forgot", "Request a code"),
					switchTo("login", "Back to sign in"),
				),
	);
}

function shared(h: H, item: Shared, signedIn: boolean, busy: boolean) {
	const files = (url: string) => [
		h.p.class("actions").children(
			h.a
				.class("button")
				.attrs({ href: url + "/model.stl", download: "" })
				.children("STL"),
			h.a
				.class("button")
				.attrs({ href: url + "/source.json", download: "design.brozzle.json" })
				.children("Editable file"),
		),
		signedIn
			? h.button.disabled(busy).on("click", Message.Save({ url })).children("Save a copy")
			: h.a
					.class("button")
					.attr("href", "/login?next=" + path)
					.children("Sign in to save a copy"),
	];
	const preview = (url: string, size: number[]) => [
		h.img.class("preview").attrs({ alt: "Model preview", loading: url === base ? undefined : "lazy", src: url + "/iso.png" }),
		h.p(size.join(" × ") + " mm"),
	];
	const card = (url: string, title: string, size: number[]) => h.section.key(url).children(h.h2(title), preview(url, size), files(url));
	if (item.kind === "design")
		return [
			h.section.children(h.small(`SHARED DESIGN · ${item.versions.length} ${item.versions.length === 1 ? "VERSION" : "VERSIONS"}`), h.h1(item.name)),
			...item.versions.map((v) => card(`${base}/${item.design}/${v.number}`, "v" + v.number, v.size)),
		];
	if (item.kind === "project")
		return [
			h.section.children(h.small("SHARED PROJECT"), h.h1(item.name)),
			...item.designs.map((d) => card(`${base}/${d.design}/${d.version}`, `${d.name} · v${d.version}`, d.size)),
			h.section.children(
				h.h2("Parts"),
				item.parts.length
					? item.parts.map((p) =>
							h.div
								.class("row")
								.children(
									h.span.children(h.strong(p.name), p.variant && [h.br, p.variant]),
									p.url ? h.a.attrs({ href: p.url, target: "_blank", rel: "noopener noreferrer nofollow" }).children("×" + p.quantity) : "×" + p.quantity,
								),
						)
					: "No parts.",
			),
		];
	return h.section.children(
		h.small("SHARED DESIGN · V" + item.version),
		h.h1(item.name),
		preview(base, item.size),
		item.parameters.filter((p) => !p.model).map((p) => h.div.class("row").children(h.span(p.name), String(p.expression ?? p.value ?? ""))),
		files(base),
	);
}

function review(h: H, card: Review, busy: boolean) {
	const f = card.facts;
	const facts = {
		Printer: f.printer,
		Filament: f.filament,
		Plate: f.plate,
		Layer: f.layer,
		Time: f.minutes && f.minutes + " min",
		Material: f.grams && f.grams + " g",
	};
	return h.section.children(
		h.small("PRINT REQUEST · " + (card.agent || "Studio")),
		h.h1(f.file),
		card.picture && h.img.class("preview").attrs({ alt: "Design preview", src: "/" + card.picture }),
		Object.entries(facts).map(([name, value]) => h.div.class("row").children(h.strong(name), String(value ?? "Unknown"))),
		h.p.children(card.note, card.progress == null ? "" : ` ${card.progress}%`),
		card.status === "awaiting_approval"
			? [
					h.p.children("Check that the plate is clear. ", f.ignoresFilamentCheck && "Warning! The filament check is disabled."),
					h.button
						.disabled(busy)
						.on("click", Message.Decide({ allow: false }))
						.children("Decline"),
					" ",
					h.button
						.class("primary")
						.disabled(busy)
						.on("click", Message.Decide({ allow: true }))
						.children("Approve print"),
				]
			: h.a.class("button").attr("href", "/prints").children("Print history"),
	);
}

const Portal = Html.component({ name: "Portal", model: State, message: Message, restore: false }).make({
	init: ($) => $.set({ me: null, mode: "login", requested: false, shared: null, review: null, busy: false, decided: false, error: "" }).run(Open.make()),
	update: {
		Opened: ($, { me, mode, error }) => {
			const opened = $.evolve({ me, mode, error });
			if (path.startsWith("/s/")) return opened.run(Share.make());
			if (path.startsWith("/prints/")) return opened.run(ReadPrint.make({ wait: false }));
			return opened;
		},
		Switched: ($, { mode }) => $.evolve({ mode, requested: false, error: "" }),
		Submitted: ($) => ($.model.busy ? $.model : $.evolve({ busy: true, error: "" }).run(Authenticate.make({ mode: $.model.mode }))),
		RequestedCode: ($) => $.evolve({ mode: "reset", requested: true, busy: false }),
		Shared: ($, { item }) => $.evolve({ shared: item }),
		Save: ($, { url }) => ($.model.busy || !$.model.me?.workspace ? $.model : $.evolve({ busy: true, error: "" }).run(Save.make({ url }))),
		Reviewed: ($, { card }) => {
			const shown = $.evolve({ review: card });
			return ["done", "awaiting_approval"].includes(card.status) ? shown : shown.run(ReadPrint.make({ wait: true }));
		},
		Decide: ($, { allow }) =>
			$.model.busy || $.model.review?.status !== "awaiting_approval" ? $.model : $.evolve({ busy: true, error: "" }).run(Decide.make({ allow })),
		Decided: ($) => $.evolve({ decided: true }).run(Reload.make().pipe(Command.asNoop)),
		Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }),
	},
	view: (h, state) =>
		h.div.children(
			h.header.children(
				h.a.attr("href", "/").children(h.img.attrs({ src: "/icon.svg", alt: "" }), "brozzle"),
				h.nav.children(state.me?.workspace && [h.a.attr("href", "/designs").children("Designs"), h.a.attr("href", "/account").children("Settings")]),
			),
			h.main
				.class(path === "/login" && "compact")
				.children(
					notice(h, state.error),
					h.div
						.attr("id", "view")
						.children(
							path === "/login" && state.me && login(h, state.me, state),
							state.shared && shared(h, state.shared, !!state.me?.workspace, state.busy),
							state.decided ? "Decision received." : state.review && review(h, state.review, state.busy),
						),
				),
		),
});

BrowserHost.mount(Portal, {}, document.getElementById("portal")!).pipe(Layer.launch, Effect.runFork);
