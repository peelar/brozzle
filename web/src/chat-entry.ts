import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { copy } from "./insecure.ts";
import { AppRoute, StudioDef } from "./studio.ts";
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
	Copy: {},
	CopiedCommand: { isCopied: Schema.Boolean },
});

const CopyCommand = Command.make("CopyCommand", { args: { text: Schema.String } }, ({ text }) =>
	Effect.promise(async () => Change.CopiedCommand({ isCopied: await copy(text) })),
);

const Start = Html.component({
	name: "Start",
	/** `command` installs the Mac app from Terminal. Without it, `download` is the app itself. */
	props: Schema.Struct({ href: Schema.String, download: Schema.NullOr(Schema.String), command: Schema.NullOr(Schema.String) }),
	/** No studio is chosen while the address of another one is typed. */
	model: Schema.Struct({ studios: Schema.Array(Schema.String), chosen: Schema.String, text: Schema.String, isWrong: Schema.Boolean, isCopied: Schema.Boolean }),
	message: Change,
	restore: false,
}).make({
	init: () => {
		const studios = remembered();
		return { studios, chosen: studios[0] ?? "", text: "", isWrong: false, isCopied: false };
	},
	update: {
		Copy: ($) => ($.props.command ? $.run(CopyCommand.make({ text: $.props.command })) : $.model),
		CopiedCommand: ($, { isCopied }) => $.evolve({ isCopied }),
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
	view: (h, { studios, chosen, text, isWrong, isCopied }) => {
		const address = [
			h.label.children(
				"Studio address",
				h.input
					.attrs({
						type: "text",
						inputmode: "url",
						autocapitalize: "none",
						autocomplete: "off",
						spellcheck: "false",
						placeholder: "https://studio.example.com",
						"aria-describedby": "studio-address-help",
						"aria-invalid": isWrong ? "true" : undefined,
					})
					.value(text)
					.on("input", ({ value }) => Change.Typed({ text: value })),
			),
			h.p
				.class(isWrong ? "note-error" : "meta")
				.attrs({ role: isWrong ? "alert" : undefined, id: "studio-address-help" })
				.children(isWrong ? "Enter an address such as https://studio.example.com." : "Or paste the link from Connect a device, in the studio."),
		];
		const open = h.button.class("button primary").attr("type", "submit").children("Open studio");
		const form = () =>
			h.form
				.class("fields")
				.attrs({ novalidate: "" })
				.on("submit", () => Change.Submitted());
		const { download, command } = h.props;
		const app = download && h.a.attrs({ href: download, target: "_blank", rel: "noopener noreferrer" });
		if (!studios.length) {
			return h.section.key("none").children(
				h.h1("Get started"),
				h.p.children(
					"Brozzle runs on your Mac. It designs parts with AI, slices them and sends them to your printer.",
					h.span.class("only-wide").children(" Then open it here from any browser."),
				),
				// A phone can't install it, only open the studio on a Mac, and the Mac shows a code that does that.
				h.p
					.class("from-phone only-narrow")
					.children("Installed Brozzle on your Mac? There, choose ", h.strong("Connect a device"), " in the sidebar and scan the code with this phone."),
				command
					? h.div
							.class("install only-wide")
							.children(
								h.p.class("meta").children("To install it, paste this into Terminal on your Mac:"),
								h.div
									.class("copy-row")
									.children(
										h.pre.attr("tabindex", "0").children(command),
										IconButton(h, { icon: isCopied ? "check" : "copy", label: isCopied ? "Copied" : "Copy the install command", onPress: Change.Copy() }),
									),
							)
					: app && app.class("button primary only-wide").children(Icon(h, "download"), "Download for Mac", Icon(h, "next")),
				// A phone opens a studio from the Mac's code, never by its address.
				h.details.class("only-wide").children(h.summary.class("text-button").children("Connect to your studio"), form().children(address, open)),
			);
		}
		return h.section.key("some").children(
			h.h1("Open a studio"),
			form().children(
				h.div.class("studio-picker").children(
					h.label.class("field").children(
						"Studio",
						h.select
							.value(chosen)
							.on("change", ({ value }) => Change.Chose({ origin: value }))
							.children(
								studios.map((origin) => h.option.key(origin).attr("value", origin).children(new URL(origin).host)),
								h.option.key("").attr("value", "").children("Another studio…"),
							),
					),
					chosen && IconButton(h, { icon: "trash", label: `Forget ${new URL(chosen).host}`, onPress: Change.Forgot() }).attr("type", "button"),
				),
				!chosen && address,
				open,
			),
		);
	},
});

export const chatEntry = StudioDef.fragment((h, download: string | undefined, command: string | undefined, start: string) =>
	h.main.class("onboarding").children(
		h.div.class("studio-choice").children(
			h.header.children(Wordmark(h, AppRoute.NewChat.href())),
			Start(h, { props: { href: start, download: download ?? null, command: command ?? null } }),
			h.footer.children(
				// It has no chat and no printer: it opens, adjusts and slices a file.
				h.a.attr("href", start).children("Open a design file"),
				// They stay here when the person moves on to a studio, which has its own address.
				AsyncResult.getOrElse(h.queries.designs, () => []).length > 0 && h.a.attr("href", AppRoute.Designs.href()).children("Designs in this browser"),
				h.a.attr("href", "https://github.com/peelar/brozzle/blob/main/docs/server.md").children("Run it on a server"),
			),
		),
	),
);
