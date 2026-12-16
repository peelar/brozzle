import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { StudioDef } from "./studio.ts";
import { Icon, IconButton, Wordmark } from "./ui.ts";

const storageKey = "brozzle.studios";

/** The studios opened from this browser, the last one first. Only their addresses: each keeps its own sign-in. */
function remembered(): readonly string[] {
	try {
		const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
		return Array.isArray(saved) ? saved.filter((origin) => typeof origin === "string" && studio(origin)?.origin === origin) : [];
	} catch {
		// The browser may block storage. Opening a studio works without it.
		return [];
	}
}

/** Where to go for what somebody typed or pasted: a studio's address, or a link that signs this browser in. */
export function studio(text: string): { origin: string; href: string } | undefined {
	const typed = text.trim();
	const url = URL.parse(/^https?:\/\//i.test(typed) ? typed : /^[\w.-]+(:\d+)?(\/|$)/.test(typed) ? "https://" + typed : "");
	if (!url || url.username || url.password) return;
	return { origin: url.origin, href: url.pathname === "/login" && url.hash ? url.href : url.origin };
}

const Remember = Command.make("RememberStudios", { args: { studios: Schema.Array(Schema.String), open: Schema.NullOr(Schema.String) } }, ({ studios, open }) =>
	Effect.sync(() => {
		try {
			localStorage.setItem(storageKey, JSON.stringify(studios));
		} catch {
			// Remembering is optional.
		}
		// The studio opens at its own address, so its sign-in never passes through this site.
		if (open) location.assign(open);
	}),
);

const Change = UiSchema.TaggedEnum({
	Chose: { origin: Schema.String },
	Typed: { text: Schema.String },
	Submitted: {},
	Forgot: {},
});

const Start = Html.component({
	name: "Start",
	props: Schema.Struct({ href: Schema.String }),
	/** No studio is chosen while the address of another one is typed. */
	model: Schema.Struct({ studios: Schema.Array(Schema.String), chosen: Schema.String, text: Schema.String, isWrong: Schema.Boolean }),
	message: Change,
	restore: false,
}).make({
	init: () => {
		const studios = remembered();
		return { studios, chosen: studios[0] ?? "", text: "", isWrong: false };
	},
	update: {
		Chose: ($, { origin }) => $.evolve({ chosen: origin, isWrong: false }),
		Typed: ($, { text }) => $.evolve({ text, isWrong: false }),
		Submitted: ($) => {
			const found = studio($.model.chosen || $.model.text);
			if (!found) return $.evolve({ isWrong: true });
			const studios = [found.origin, ...$.model.studios.filter((origin) => origin !== found.origin)];
			return $.run(Remember.make({ studios, open: found.href }).pipe(Command.asNoop));
		},
		Forgot: ($) => {
			const studios = $.model.studios.filter((origin) => origin !== $.model.chosen);
			return $.evolve({ studios, chosen: studios[0] ?? "" }).run(Remember.make({ studios, open: null }).pipe(Command.asNoop));
		},
	},
	view: (h, { studios, chosen, text, isWrong }) => {
		const address = [
			h.label.children(
				"Studio address",
				h.input
					.attrs({
						type: "text", inputmode: "url", autocapitalize: "none", autocomplete: "off", spellcheck: "false", placeholder: "https://studio.example.com",
						"aria-describedby": "studio-address-help", "aria-invalid": isWrong ? "true" : undefined,
					})
					.value(text)
					.on("input", ({ value }) => Change.Typed({ text: value })),
			),
			h.p.class(isWrong ? "note-error" : "meta").attrs({ role: isWrong ? "alert" : undefined, id: "studio-address-help" })
				.children(isWrong ? "Enter an address such as https://studio.example.com." : "Or paste the link from Use from my phone, in the studio’s settings."),
		];
		const open = h.button.class("button primary").attr("type", "submit").children("Open studio");
		const form = () => h.form.class("fields").attrs({ novalidate: "" }).on("submit", () => Change.Submitted());
		const inBrowser = h.a.class("button", !studios.length && "primary").attr("href", h.props.href).children(Icon(h, "designs"), "Continue in browser", Icon(h, "next"));
		if (!studios.length) {
			return h.section.key("none").children(
				h.h1("Get started"),
				h.p("Edit and slice models in your browser. Connect a studio for AI design and direct printing."),
				inBrowser,
				h.details.children(h.summary.children(Icon(h, "plug"), "Connect to an existing studio", Icon(h, "next")), form().children(address, open)),
			);
		}
		return h.section.key("some").children(
			h.h1("Open a studio"),
			form().children(
				h.div.class("studio-picker").children(
					h.label.class("field").children(
						"Studio",
						h.select.value(chosen).on("change", ({ value }) => Change.Chose({ origin: value })).children(
							studios.map((origin) => h.option.key(origin).attr("value", origin).children(new URL(origin).host)),
							h.option.key("").attr("value", "").children("Another studio…"),
						),
					),
					chosen && IconButton(h, { icon: "trash", label: `Forget ${new URL(chosen).host}`, onPress: Change.Forgot() }).attr("type", "button"),
				),
				!chosen && address,
				open,
			),
			h.p.class("or").children("or"),
			inBrowser,
		);
	},
});

export const accountLink = StudioDef.fragment((h, library: string | undefined) =>
	library && h.a.class("cloud-account").attrs({ href: library === "guest" ? "/#login" : "/", rel: "external" }).children(Icon(h, "back"), library === "guest" ? "Log in" : "Account"),
);

export const chatEntry = StudioDef.fragment((h, library: string | undefined, download: string | undefined, start: string) =>
	h.main.class("onboarding").children(
		h.div.class("studio-choice").children(
			h.header.children(Wordmark(h), accountLink(h, library)),
			Start(h, { props: { href: start } }),
			h.footer.children(
				h.a.attr("href", "https://github.com/peelar/brozzle#run-it-from-source").children("Set up a studio"),
				download && h.a.class("only-wide mac-download").attrs({ href: download, target: "_blank", rel: "noopener noreferrer" }).children(Icon(h, "download"), "Download for Mac"),
			),
		),
	),
);
