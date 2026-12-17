// Studio links to a design or a project. The studio serves one until it expires or is revoked; copies already downloaded stay with whoever took them.
import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button, Dialog } from "effect/ui/kit";
import { copy } from "./insecure.ts";
import { wire } from "./studio.ts";
import { date, Icon, IconButton } from "./ui.ts";

type Kind = "design" | "project";
/** Links of the kind "version" were made before whole designs could be shared, and show one version. */
type Link = { id: string; kind: Kind | "version"; design: string; version: number; expires: number | null };
type Change = { design: string; days: number } | { project: string; days: number } | { revoke: string };

async function links<T>(change?: Change): Promise<T> {
	const response = await fetch("/links", change ? { method: "POST", body: JSON.stringify(change), headers: { "content-type": "application/json" } } : {})
		.catch(() => Promise.reject(new Error("The studio can't be reached. Check the connection and try again.")));
	const answer = await response.json().catch(() => ({}));
	if (!response.ok) throw new Error(answer.error ?? `The studio answered with an error (${response.status}).`);
	return answer;
}
const address = (id: string) => `${location.origin}/s/${id}`;
const belongs = (link: Link, kind: Kind, id: string) => link.design === id && (kind === "project" ? link.kind === "project" : link.kind !== "project");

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
export const LinksEvents = UiSchema.TaggedEnum({ Closed: {} });

/** Makes the change, if any, then lists the links to this design or project. */
const Update = Command.make("UpdateLinks", { args: { kind: wire<Kind>(), id: Schema.String, change: wire<Change | null>() } }, ({ kind, id, change }) =>
	Effect.tryPromise({
		try: async () => {
			if (change) await links(change);
			return (await links<Link[]>()).filter((link) => belongs(link, kind, id));
		},
		catch: (error) => (error as Error).message,
	}).pipe(Effect.match({ onSuccess: (found) => LinksMessage.Loaded({ links: found }), onFailure: (reason) => LinksMessage.Failed({ reason }) })),
);
const Copy = Command.make("CopyLink", { args: { id: Schema.String } }, ({ id }) =>
	Effect.promise(async () => LinksMessage.Copied({ id, ok: await copy(address(id)) })),
);

const EXPIRY = [[30, "In 30 days"], [1, "In 24 hours"], [90, "In 90 days"], [0, "Never"]] as const;
const ABOUT = {
	design: "Anyone with the link can see every version of this design, including versions you save later, and download an editable copy of any of them. Chats and version notes stay private. Revoking a link won’t recall downloaded copies.",
	project: "Anyone with the link can see this project as it changes: its name, its design versions and its parts list, and download an editable copy of each design. Chats, requirements and costs stay private. Revoking a link won’t recall downloaded copies.",
};

/** Opened by its owner, it starts open, has no button of its own and says when it closes. */
export const LinksDialog = Html.component({
	name: "LinksDialog",
	props: Schema.Struct({ kind: wire<Kind>(), id: Schema.String, name: Schema.String, opened: Schema.optional(Schema.Boolean) }),
	model: Schema.Struct({
		open: Schema.Boolean,
		links: Schema.NullOr(wire<readonly Link[]>()),
		days: Schema.Number,
		busy: Schema.Boolean,
		error: Schema.NullOr(Schema.String),
		copied: Schema.NullOr(Schema.String),
	}),
	message: LinksMessage,
	events: LinksEvents,
	restore: false,
}).make({
	init: ($) => {
		const { kind, id, opened } = $.props;
		const next = $.set({ open: !!opened, links: null, days: 30, busy: !!opened, error: null, copied: null });
		return opened ? next.run(Update.make({ kind, id, change: null })) : next;
	},
	update: {
		Requested: ($, { open }) => {
			const { kind, id, opened } = $.props;
			if (open) return $.model.open ? $.model : $.evolve({ open, busy: true, error: null, copied: null }).run(Update.make({ kind, id, change: null }));
			const next = $.evolve({ open, error: null, copied: null });
			return opened ? next.emit(LinksEvents.Closed()) : next;
		},
		Loaded: ($, { links: found }) => $.evolve({ links: found, busy: false }),
		Failed: ($, { reason }) => $.evolve({ error: reason, busy: false }),
		ChoseDays: ($, { days }) => $.evolve({ days }),
		ClickedCreate: ($) => {
			const { kind, id } = $.props;
			const change = kind === "project" ? { project: id, days: $.model.days } : { design: id, days: $.model.days };
			return $.model.busy ? $.model : $.evolve({ busy: true, error: null }).run(Update.make({ kind, id, change }));
		},
		ClickedRevoke: ($, { id }) => $.model.busy ? $.model : $.evolve({ busy: true, error: null, copied: null })
			.run(Update.make({ kind: $.props.kind, id: $.props.id, change: { revoke: id } })),
		ClickedCopy: ($, { id }) => $.run(Copy.make({ id })),
		Copied: ($, { id, ok }) => $.evolve({ copied: ok ? id : null, error: ok ? null : "Copying didn’t work here. Open the link and copy its address." }),
	},
	view: (h, { open, links: found, days, busy, error, copied }) => {
		const { kind, name, opened } = h.props;
		const title = kind === "project" ? "Share project" : "Share link";
		return Dialog(h, {
			props: { open },
			onEmit: {
				RequestedOpen: () => LinksMessage.Requested({ open: true }),
				RequestedClose: () => LinksMessage.Requested({ open: false }),
				Settled: () => undefined,
			},
			view: (dialog) =>
				h.div.children(
					!opened && dialog.trigger(h.button.class("icon-button").attrs({ "aria-label": title, title })).children(Icon(h, "share")),
					dialog.portal(h.div)?.children(
						dialog.backdrop(h.div.class("backdrop")),
						dialog.viewport(h.div.class("viewport")).children(
							dialog.popup(h.div.class("popup", "share-links")).children(
								dialog.title(h.h2.class("tag")).children(title),
								h.p.class("meta").children(name),
								dialog.description(h.p).children(ABOUT[kind]),
								h.form.class("fields").on("submit", () => LinksMessage.ClickedCreate()).children(
									h.label.class("field").children("Expires",
										h.select.value(String(days)).on("change", ({ value }) => LinksMessage.ChoseDays({ days: Number(value) })).children(
											EXPIRY.map(([value, label]) => h.option.key(String(value)).attr("value", String(value)).children(label)),
										)),
									h.div.class("actions").children(
										Button(h, { props: { type: "submit", disabled: busy } }).class("button primary").children("Create link"),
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
													h.a.attrs({ href: `/s/${link.id}`, target: "_blank" }).children(
														link.kind === "version" ? `Only v${link.version}` : kind === "project" ? "Project" : "All versions",
													),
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
