import { Effect, Layer, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";
import type { PlateArea, Print } from "../../src/api.ts";
import { cadWords, type Subject, wordedCheck } from "../../src/design-name.ts";
import { type Access, attempt, notice, request, wire } from "./portal-common.ts";
import { LiveCamera } from "./camera.ts";
import { Actions, IconLink, plannedPause, PrintColors, turned, Warnings } from "./ui.ts";
import css from "./portal.css?inline";

// Built with the app's, so that both share buttons.css.
const sheet = new CSSStyleSheet();
sheet.replaceSync(css);
document.adoptedStyleSheets = [sheet];

const channel = new BroadcastChannel("brozzle-session");
channel.onmessage = () => location.reload();
window.addEventListener("pageshow", (event) => {
	if (event.persisted) location.reload();
});
// A pairing link pasted into the login page only changes its fragment.
window.addEventListener("hashchange", () => location.reload());
const next = new URLSearchParams(location.search).get("next") || "/";
const target = next.startsWith("/") && URL.parse(next, location.origin)?.origin === location.origin ? next : "/";
function changed(to: string) {
	channel.postMessage("changed");
	location.replace(to);
}

const path = location.pathname;
const id = path.split("/")[2];
const base = "/shared/" + id;
/**
 * Whether this tab came here from another of the studio's pages, such as the Mac app's design page. The Navigation API lists only this
 * site's pages, so a share link opened fresh has none. Their addresses are hidden by the studio's no-referrer policy, so Back goes back in history.
 */
const cameFromStudio = "navigation" in globalThis && (navigation.currentEntry?.index ?? 0) > 0;
/** A size as SolidCraft saves it. A plain number gets its unit, and a formula such as `2 * wallThickness` reads as words. */
const sizeText = ({ expr, unit = "" }: { expr: string; unit?: string }) =>
	/^\s*-?[\d.]+\s*$/.test(expr) ? `${expr.trim()} ${unit}`.trim() : wordedCheck(expr);
type Review = Print & Pick<Subject, "name" | "picture" | "isColored">;
type Shared = { name: string } & (
	| { kind: "version"; version: number; size: number[]; plates?: number; parameters: { name: string; expr: string; unit?: string; model?: boolean }[] }
	| { kind: "design"; design: string; versions: { number: number; size: number[]; plates?: number }[] }
	| {
			kind: "project";
			designs: { design: string; name: string; version: number; size: number[]; plates?: number }[];
			parts: { name: string; variant?: string; url?: string; quantity: number }[];
	  }
);
const State = Schema.Struct({
	me: Schema.NullOr(wire<Access>()),
	shared: Schema.NullOr(wire<Shared>()),
	review: Schema.NullOr(wire<Review>()),
	busy: Schema.Boolean,
	decided: Schema.Boolean,
	error: Schema.String,
});
const Message = UiSchema.TaggedEnum({
	Opened: { me: wire<Access>(), error: Schema.String },
	Shared: { item: wire<Shared>() },
	Save: { url: Schema.String },
	Reviewed: { card: wire<Review>() },
	Decide: { allow: Schema.Boolean },
	Decided: {},
	WentBack: {},
	Failed: { reason: Schema.String },
});

// Consume the fragment once. Only the redemption request receives the code.
const Open = Command.make("OpenPortal", {}, () =>
	attempt(async (signal) => {
		const me = await request<Access>(signal, "/access");
		let error = "";
		if (path === "/login") {
			const given = new URLSearchParams(location.hash.slice(1));
			const code = given.get("code");
			if (code) history.replaceState(null, "", path + location.search);
			if (me.workspace) location.replace(target);
			else if (code) {
				try {
					await request(signal, "/access/use-code", { code });
					// The studio's first screen says it worked, once. The Mac app's own window signs itself in without asking.
					if (!me.app) sessionStorage.setItem("brozzle-paired", /Mobi/.test(navigator.userAgent) ? "phone" : "browser");
					changed(target);
				} catch (cause) {
					error = (cause as Error).message;
				}
			}
		}
		return Message.Opened({ me, error });
	}, Message.Failed),
);
const Share = Command.make("ReadShare", {}, () => attempt(async (signal) => Message.Shared({ item: await request<Shared>(signal, base) }), Message.Failed));
const Save = Command.make("SaveSharedDesign", { args: { url: Schema.String } }, ({ url }) =>
	attempt(async (signal) => {
		const share = await request<{ name: string; kind: string; design: unknown; plates?: PlateArea[] }>(signal, url + "/source.json");
		const result = await request<{ design: string }>(signal, "/api/designs", {
			name: share.name,
			kind: share.kind,
			source: share.design,
			plates: share.plates,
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
const Back = Command.make("GoBack", {}, () => Effect.sync(() => history.back()));
const Reload = Command.make("ReloadReview", {}, () => Effect.sync(() => location.reload()).pipe(Effect.delay(800)));

type H = Html.H<typeof Message.Type>;
/** A browser signs in once with a link from a device that is signed in, or from the computer that runs the studio, as in t3code. */
function login(h: H, me: Access) {
	const command = (text: string) => h.pre.children(h.code(text));
	if (me.mac)
		return h.section.children(
			h.h1("Connect this browser"),
			h.p.children(
				"In Brozzle on your Mac, choose ",
				...(["127.0.0.1", "localhost"].includes(location.hostname)
					? [h.strong("Studio → Open Page in Browser"), "."]
					: [h.strong("Studio → Connect a Device"), " and scan the code, or open its link here."]),
			),
		);
	return h.section.children(
		h.h1("Connect this browser"),
		h.p("Brozzle has no passwords. A browser or phone signs in once with a link, and stays signed in while you use it."),
		h.h2("From a device that is signed in"),
		h.p.children("Choose ", h.strong("Connect a device"), ". Scan its code with a phone, or copy its link for another computer."),
		h.h2("With the brozzle command"),
		h.p(
			"On the computer that runs the studio, or on a Mac whose Brozzle app is signed in to it, run this. Then open the link it shows here, or scan its code:",
		),
		command("brozzle pair"),
		h.p.children(
			"From source, run ",
			h.code("npm run brozzle -- pair"),
			". ",
			h.a
				.attrs({ href: "https://github.com/peelar/brozzle/blob/main/docs/server.md#sign-in", target: "_blank", rel: "noopener noreferrer" })
				.children("More on signing in"),
		),
	);
}

function shared(h: H, item: Shared, signedIn: boolean, busy: boolean) {
	// Signed in, the copy is what matters. Anyone else came for the file.
	const files = (url: string) => {
		const stl = h.a
			.class("button", !signedIn && "primary")
			.attrs({ href: url + "/model.stl", download: "" })
			.children("STL");
		return signedIn
			? Actions(h, h.button.class("button primary").disabled(busy).on("click", Message.Save({ url })).children("Save a copy"), stl)
			: Actions(
					h,
					stl,
					h.a
						.class("text-button")
						.attr("href", "/login?next=" + path)
						.children("Sign in to save a copy"),
				);
	};
	const preview = (url: string, { size, plates }: { size: number[]; plates?: number }) => [
		h.img.class("preview").attrs({ alt: "Model preview", loading: url === base ? undefined : "lazy", src: url + "/iso.png" }),
		h.p.class("shared-file").children(
			plates ? `${plates} plates` : size.join(" × ") + " mm",
			h.a
				.class("text-button")
				.attrs({ href: url + "/source.json", download: "design.brozzle.json" })
				.children("Editable file"),
		),
	];
	const card = (url: string, title: string, of: { size: number[]; plates?: number }) => h.section.key(url).children(h.h2(title), preview(url, of), files(url));
	if (item.kind === "design")
		return [
			h.section.children(h.small(`SHARED DESIGN · ${item.versions.length} ${item.versions.length === 1 ? "VERSION" : "VERSIONS"}`), h.h1(item.name)),
			...item.versions.map((v) => card(`${base}/${item.design}/${v.number}`, "v" + v.number, v)),
		];
	if (item.kind === "project")
		return [
			h.section.children(h.small("SHARED PROJECT"), h.h1(item.name)),
			...item.designs.map((d) => card(`${base}/${d.design}/${d.version}`, `${d.name} · v${d.version}`, d)),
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
		preview(base, item),
		item.parameters.filter((p) => !p.model).map((p) => h.div.class("row").children(h.span.class("parameter-name").children(cadWords(p.name)), sizeText(p))),
		files(base),
	);
}

function review(h: H, card: Review, busy: boolean) {
	const f = card.facts;
	const facts = {
		Printer: f.printer,
		Filament: f.filament,
		"Build plate": f.plate,
		Layer: f.layer,
		...(turned(f.rotation) && { Orientation: turned(f.rotation) }),
		Time: f.minutes && f.minutes + " min",
		Material: f.grams && f.grams + " g",
		File: f.file,
		...(f.pauses?.length && {
			Pauses: f.pauses
				.map(({ layer, minutes, reason }) => plannedPause(layer, card.status === "awaiting_approval" ? Date.now() + minutes * 60_000 : null, reason))
				.join(". "),
		}),
	};
	return h.section.children(
		h.small("PRINT REQUEST · " + (card.agent || "Studio")),
		card.picture && h.img.class("preview").attrs({ alt: "Design preview", src: "/" + card.picture }),
		h.h1(card.name),
		Object.entries(facts).map(([name, value]) => h.div.class("row").children(h.strong(name), String(value ?? "Unknown"))),
		h.p.children(card.note, card.progress == null ? "" : ` ${card.progress}%`),
		card.status === "awaiting_approval"
			? [
					PrintColors(h, f, card.isColored),
					Warnings(h, card.warnings, f.ignoresFilamentCheck),
					card.camera && LiveCamera(h, "/" + card.camera, f.printer, "The plate now, live"),
					h.p.children("Check that the plate is clear."),
					Actions(
						h,
						h.button
							.class("button primary")
							.disabled(busy)
							.on("click", Message.Decide({ allow: true }))
							.children("Approve print"),
						h.button
							.class("button")
							.disabled(busy)
							.on("click", Message.Decide({ allow: false }))
							.children("Decline"),
					),
				]
			: h.a.class("button").attr("href", "/prints").children("Print history"),
	);
}

const Portal = Html.component({ name: "Portal", model: State, message: Message, restore: false }).make({
	init: ($) => $.set({ me: null, shared: null, review: null, busy: false, decided: false, error: "" }).run(Open.make()),
	update: {
		Opened: ($, { me, error }) => {
			const opened = $.evolve({ me, error });
			if (path.startsWith("/s/")) return opened.run(Share.make());
			if (path.startsWith("/prints/")) return opened.run(ReadPrint.make({ wait: false }));
			return opened;
		},
		Shared: ($, { item }) => $.evolve({ shared: item }),
		Save: ($, { url }) => ($.model.busy || !$.model.me?.workspace ? $.model : $.evolve({ busy: true, error: "" }).run(Save.make({ url }))),
		Reviewed: ($, { card }) => {
			const shown = $.evolve({ review: card });
			return ["done", "awaiting_approval"].includes(card.status) ? shown : shown.run(ReadPrint.make({ wait: true }));
		},
		Decide: ($, { allow }) =>
			$.model.busy || $.model.review?.status !== "awaiting_approval" ? $.model : $.evolve({ busy: true, error: "" }).run(Decide.make({ allow })),
		Decided: ($) => $.evolve({ decided: true }).run(Reload.make().pipe(Command.asNoop)),
		WentBack: ($) => $.run(Back.make().pipe(Command.asNoop)),
		Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }),
	},
	view: (h, state) =>
		h.div.children(
			h.header.children(
				path.startsWith("/s/") &&
					cameFromStudio &&
					IconLink(h, { icon: "back", label: "Back", href: "/" }).on("click", Message.WentBack(), { preventDefault: true }),
				h.a.attr("href", "/").children(h.img.attrs({ src: "/icon.svg", alt: "" }), "brozzle"),
				h.nav.children(state.me?.workspace && [h.a.attr("href", "/projects").children("Projects"), h.a.attr("href", "/devices").children("Settings")]),
			),
			h.main
				.class(path === "/login" && "compact")
				.children(
					notice(h, state.error),
					h.div
						.attr("id", "view")
						.children(
							path === "/login" && state.me && login(h, state.me),
							state.shared && shared(h, state.shared, !!state.me?.workspace, state.busy),
							state.decided ? "Decision received." : state.review && review(h, state.review, state.busy),
						),
				),
		),
});

BrowserHost.mount(Portal, {}, document.getElementById("portal")!).pipe(Layer.launch, Effect.runFork);
