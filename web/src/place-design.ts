// Moving a design to another project, or putting a copy of it there.
import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button, Dialog } from "effect/ui/kit";
import type { Design, Placement, Project } from "../../src/api.ts";
import { adriftWithout, placedIn } from "../../src/assembly.ts";
import { KEPT_DAYS } from "../../src/pieces.ts";
import { sharedProjects } from "./links.ts";
import { Navigation, post, wire } from "./studio.ts";
import { Icon } from "./ui.ts";

export const holdersOf = (projects: readonly Project[], design: string) => projects.filter(({ designs }) => designs.some((link) => link.design === design));
/** The design of a project that holds nothing else. Such a one-off opens on its design. */
export const onlyDesign = ({ designs, parts, notes, brief }: Project) =>
	designs.length === 1 && !parts.length && !notes?.length && !brief ? designs[0] : undefined;
const listed = (names: readonly string[]) => new Intl.ListFormat("en").format(new Set(names));

/** What happens to the project it is in, to its bought parts and to the copy. */
export function placingNote(projects: readonly Project[], { design, project, copy }: Placement): string {
	const holders = holdersOf(projects, design).filter(({ id }) => id !== project);
	const parts = listed((copy ? holders.slice(0, 1) : holders).flatMap((holder) => placedIn(holder, design).map((part) => `${part.quantity} × ${part.name}`)));
	if (copy) return `The copy has every version. Later changes to one don’t reach the other.${parts && ` It adds ${parts} to buy.`}`;
	const adrift = listed(holders.flatMap((holder) => adriftWithout(holder, design).map((part) => part.name)));
	// The project of a one-off is only there for it, so leaving that says nothing.
	const left = holders.filter((holder) => !onlyDesign(holder));
	const leaves = left.length ? `It leaves ${listed(left.map(({ name }) => name))}${parts && ` and takes ${parts} along`}.` : "";
	return adrift ? `${leaves} Place ${adrift} again after that: nobody said which design it sits in.` : leaves;
}

/** What deleting a design leaves of the parts placed in it. */
export function orphansNote(projects: readonly Project[], design: string): string {
	const parts = listed(holdersOf(projects, design).flatMap((holder) => placedIn(holder, design).map((part) => part.name)));
	return parts && ` ${parts} stays on the shopping list, without a place.`;
}

/** Where what was deleted can be restored. */
export const restoreNote = `You can restore it for ${KEPT_DAYS} days from Recently deleted, below your projects.`;

/** What goes with a project. A design that another project has too stays there. */
export function deletingNote(projects: readonly Project[], designs: readonly Design[], project: Project): string {
	const held = designs.filter(({ id }) => holdersOf([project], id).length);
	const elsewhere = held.filter(({ id }) => holdersOf(projects, id).length > 1);
	const going = held.filter((design) => !elsewhere.includes(design));
	const versions = going.reduce((sum, design) => sum + design.versions.length, 0);
	const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
	return [
		going.length
			? `This deletes ${going.length === 1 ? going[0]!.name : `its ${going.length} designs`}, with ${count(versions, "version")}. Links to ${going.length === 1 ? "it" : "them"} stop working.`
			: "It has no designs of its own.",
		elsewhere.length &&
			`${listed(elsewhere.map(({ name }) => name))} ${elsewhere.length === 1 ? "is" : "are"} in another project too and ${elsewhere.length === 1 ? "stays" : "stay"} there.`,
		"Its chats stay.",
		restoreNote,
	]
		.filter(Boolean)
		.join(" ");
}

/** The ids of the projects that a link shows, or null when that couldn't be found out. */
export const Shared = Schema.NullOr(Schema.Array(Schema.String));
export const findShared = Effect.tryPromise(sharedProjects).pipe(Effect.orElseSucceed(() => null));
/** Whoever has a link to the project sees what it holds. */
export const sharedNote = (project: Pick<Project, "id" | "name"> | undefined, shared: typeof Shared.Type) =>
	!project
		? ""
		: shared === null
			? `Couldn’t check whether ${project.name} is shared. Anyone with a link to it would see this design.`
			: shared.includes(project.id)
				? `${project.name} is shared. Anyone with its link will see this design.`
				: "";

export const placeDesign = (placement: Placement) =>
	Effect.tryPromise({ try: () => post<Project>("designs/place", placement), catch: (error) => (error as Error).message });

const Message = UiSchema.TaggedEnum({
	Found: { shared: Shared },
	Chose: { project: Schema.String },
	Submitted: {},
	Placed: { project: Schema.String },
	Failed: { reason: Schema.String },
	Cancelled: {},
});
const Events = UiSchema.TaggedEnum({ Closed: {} });
const Find = Command.make("FindSharedProjects", {}, () => findShared.pipe(Effect.map((shared) => Message.Found({ shared }))));
const Place = Command.make("PlaceDesign", { args: { placement: wire<Placement>() } }, ({ placement }) =>
	placeDesign(placement).pipe(Effect.match({ onSuccess: ({ id }) => Message.Placed({ project: id }), onFailure: (reason) => Message.Failed({ reason }) })),
);

/** Where it can go: every project but the only one it is in. One in several can be left in a single one of them. */
function choices(projects: readonly Project[], design: string, copy: boolean) {
	const holders = holdersOf(projects, design);
	return projects.filter((project) => !holders.includes(project) || (!copy && holders.length > 1));
}

/** Open for as long as it is shown. Ends on the page of the project. */
export const PlaceDesign = Html.component({
	name: "PlaceDesign",
	props: Schema.Struct({ design: wire<Design>(), copy: Schema.Boolean, projects: wire<readonly Project[]>() }),
	model: Schema.Struct({
		project: Schema.String,
		/** Undefined until it is known. */
		shared: Schema.UndefinedOr(Shared),
		busy: Schema.Boolean,
		error: Schema.String,
	}),
	message: Message,
	events: Events,
	restore: false,
}).make({
	init: ($) => {
		const { design, copy, projects } = $.props;
		return $.set({ project: choices(projects, design.id, copy)[0]?.id ?? "", shared: undefined, busy: false, error: "" }).run(Find.make());
	},
	update: {
		Found: ($, { shared }) => $.evolve({ shared }),
		Chose: ($, { project }) => $.evolve({ project, error: "" }),
		Submitted: ($) => {
			const { design, copy } = $.props;
			if ($.model.busy || $.model.shared === undefined) return $.model;
			return $.evolve({ busy: true, error: "" }).run(Place.make({ placement: { design: design.id, project: $.model.project, ...(copy && { copy }) } }));
		},
		Placed: ($, { project }) =>
			$.evolve({ busy: false })
				.run(Navigation.Project.push({ params: { id: project }, search: {} }).pipe(Command.asNoop))
				.emit(Events.Closed()),
		Failed: ($, { reason }) => $.evolve({ busy: false, error: reason }),
		Cancelled: ($) => ($.model.busy ? $.model : $.emit(Events.Closed())),
	},
	view: (h, { project, shared, busy, error }) => {
		const { design, copy, projects } = h.props;
		const note = placingNote(projects, { design: design.id, project, copy });
		const warning =
			shared !== undefined &&
			sharedNote(
				projects.find(({ id }) => id === project),
				shared,
			);
		return Dialog(h, {
			props: { open: true },
			onEmit: { RequestedOpen: () => undefined, RequestedClose: () => Message.Cancelled(), Settled: () => undefined },
			view: (dialog) =>
				dialog.portal(h.div)?.children(
					dialog.backdrop(h.div.class("backdrop")),
					dialog.viewport(h.div.class("viewport")).children(
						dialog.popup(h.div.class("popup")).children(
							dialog.title(h.h2.class("tag")).children(`${copy ? "Copy" : "Move"} ${design.name}`),
							h.form
								.class("fields")
								.on("submit", () => Message.Submitted())
								.children(
									h.label.class("field").children(
										"To project",
										h.select
											.value(project)
											.on("change", ({ value }) => Message.Chose({ project: value }))
											.children(
												choices(projects, design.id, copy).map(({ id, name }) => h.option.key(id).attr("value", id).children(name)),
												h.option.key("").attr("value", "").children("New project"),
											),
									),
									note && dialog.description(h.p).children(note),
									warning && h.p.class("warning").children(Icon(h, "alert"), h.span(warning)),
									error && h.p.class("note-error").attr("role", "alert").children(error),
									h.div.class("actions").children(
										Button(h, { props: { type: "submit", disabled: busy || shared === undefined } })
											.class("button primary")
											.children(busy && h.span.class("spinner"), copy ? "Make copy" : "Move"),
										dialog.close(h.button.class("button").attr("type", "button")).children("Cancel"),
									),
								),
						),
					),
				) ?? h.div.class("hidden"),
		});
	},
});
