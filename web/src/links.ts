// A studio link to a saved version. The studio serves it until it expires or is revoked; copies already downloaded stay with whoever took them.
import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button, Dialog } from "effect/ui/kit";
import { copy } from "./insecure.ts";
import { wire } from "./studio.ts";
import { date, Icon, IconButton } from "./ui.ts";

type Link = { id: string; design: string; version: number; expires: number | null };
type Change = { design: string; version: number; days: number } | { revoke: string };

async function links<T>(change?: Change): Promise<T> {
	const response = await fetch("/links", change ? { method: "POST", body: JSON.stringify(change), headers: { "content-type": "application/json" } } : {})
		.catch(() => Promise.reject(new Error("The studio can't be reached. Check the connection and try again.")));
	const answer = await response.json().catch(() => ({}));
	if (!response.ok) throw new Error(answer.error ?? `The studio answered with an error (${response.status}).`);
	return answer;
}
const address = (id: string) => `${location.origin}/s/${id}`;

const LinksMessage = UiSchema.TaggedEnum({
	Requested: { open: Schema.Boolean },
	Loaded: { links: wire<readonly Link[]>() },
	Failed: { reason: Schema.String },
	ChoseDays: { days: Schema.Number },
	ClickedCreate: {},
	ClickedRevoke: { id: Schema.String },
	ClickedCopy: { id: Schema.String },
	Copied: { id: Schema.String, ok: Schema.Boolean },
});

/** Makes the change, if any, then lists this design's links. */
const Update = Command.make("UpdateLinks", { args: { design: Schema.String, change: wire<Change | null>() } }, ({ design, change }) =>
	Effect.tryPromise({
		try: async () => {
			if (change) await links(change);
			return (await links<Link[]>()).filter((link) => link.design === design);
		},
		catch: (error) => (error as Error).message,
	}).pipe(Effect.match({ onSuccess: (found) => LinksMessage.Loaded({ links: found }), onFailure: (reason) => LinksMessage.Failed({ reason }) })),
);
const Copy = Command.make("CopyLink", { args: { id: Schema.String } }, ({ id }) =>
	Effect.promise(async () => LinksMessage.Copied({ id, ok: await copy(address(id)) })),
);

const EXPIRY = [[30, "In 30 days"], [1, "In 24 hours"], [90, "In 90 days"], [0, "Never"]] as const;

export const LinksDialog = Html.component({
	name: "LinksDialog",
	props: Schema.Struct({ design: Schema.String, name: Schema.String, version: Schema.Number }),
	model: Schema.Struct({
		open: Schema.Boolean,
		links: Schema.NullOr(wire<readonly Link[]>()),
		days: Schema.Number,
		busy: Schema.Boolean,
		error: Schema.NullOr(Schema.String),
		copied: Schema.NullOr(Schema.String),
	}),
	message: LinksMessage,
	restore: false,
}).make({
	init: () => ({ open: false, links: null, days: 30, busy: false, error: null, copied: null }),
	update: {
		Requested: ($, { open }) => {
			const next = $.evolve({ open, error: null, copied: null });
			return open ? next.evolve({ busy: true }).run(Update.make({ design: $.props.design, change: null })) : next;
		},
		Loaded: ($, { links: found }) => $.evolve({ links: found, busy: false }),
		Failed: ($, { reason }) => $.evolve({ error: reason, busy: false }),
		ChoseDays: ($, { days }) => $.evolve({ days }),
		ClickedCreate: ($) => $.model.busy ? $.model : $.evolve({ busy: true, error: null })
			.run(Update.make({ design: $.props.design, change: { design: $.props.design, version: $.props.version, days: $.model.days } })),
		ClickedRevoke: ($, { id }) => $.model.busy ? $.model : $.evolve({ busy: true, error: null, copied: null })
			.run(Update.make({ design: $.props.design, change: { revoke: id } })),
		ClickedCopy: ($, { id }) => $.run(Copy.make({ id })),
		Copied: ($, { id, ok }) => $.evolve({ copied: ok ? id : null, error: ok ? null : "Copying didn’t work here. Open the link and copy its address." }),
	},
	view: (h, { open, links: found, days, busy, error, copied }) => {
		const { name, version } = h.props;
		return Dialog(h, {
			props: { open },
			onEmit: {
				RequestedOpen: () => LinksMessage.Requested({ open: true }),
				RequestedClose: () => LinksMessage.Requested({ open: false }),
				Settled: () => undefined,
			},
			view: (dialog) =>
				h.div.children(
					dialog.trigger(h.button.class("design-action")).children(Icon(h, "share"), "Share link"),
					dialog.portal(h.div)?.children(
						dialog.backdrop(h.div.class("backdrop")),
						dialog.viewport(h.div.class("viewport")).children(
							dialog.popup(h.div.class("popup", "share-links")).children(
								dialog.title(h.h2.class("tag")).children("Share link"),
								h.p.class("meta").children(name, ` · v${version}`),
								dialog.description(h.p).children("Anyone with the link can preview this version and download an editable copy. Later changes stay private. Revoking a link won’t recall downloaded copies."),
								h.form.class("fields").on("submit", () => LinksMessage.ClickedCreate()).children(
									h.label.class("field").children("Expires",
										h.select.value(String(days)).on("change", ({ value }) => LinksMessage.ChoseDays({ days: Number(value) })).children(
											EXPIRY.map(([value, label]) => h.option.key(String(value)).attr("value", String(value)).children(label)),
										)),
									h.div.class("actions").children(
										Button(h, { props: { type: "submit", disabled: busy } }).class("button primary").children(`Create link to v${version}`),
									),
								),
								error && h.p.class("note-error").attr("role", "alert").children(error),
								h.section.attr("aria-label", "Links").children(
									h.h3.class("tag").children("Links"),
									found === null
										? h.span.class("spinner").attrs({ role: "status", "aria-label": "Loading links" })
										: found.length
											? h.ul.children(found.map((link) => h.li.key(link.id).children(
												h.span.children(
													h.a.attrs({ href: `/s/${link.id}`, target: "_blank" }).children(`v${link.version}`),
													h.span.class("meta").children(link.expires ? `Expires ${date(link.expires)}` : "No expiry"),
												),
												IconButton(h, { icon: copied === link.id ? "check" : "copy", label: "Copy link", onPress: LinksMessage.ClickedCopy({ id: link.id }) }),
												Button(h, { onPress: LinksMessage.ClickedRevoke({ id: link.id }), props: { disabled: busy } }).class("text-button").children("Revoke"),
											)))
											: h.p.class("meta").children("No links yet."),
								),
								dialog.close(h.button.class("icon-button popup-close").attr("aria-label", "Close")).children(Icon(h, "close")),
							),
						),
					),
				),
		});
	},
});
