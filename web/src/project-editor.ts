import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToggleGroup } from "effect/ui/kit";
import type { Chat, Design, FitTest, Placement, Project } from "../../src/api.ts";
import { designOf } from "../../src/assembly.ts";
import { edited, sizeProblem, sizesOf, withSizes } from "../../src/part-sizes.ts";
import { fitName } from "./fit.ts";
import { newId } from "./insecure.ts";
import { PartDrawing, vouchedBy } from "./part-drawing.ts";
import { deletingNote, findShared, holdersOf, onlyDesign, placeDesign, placingNote, Shared, sharedNote } from "./place-design.ts";
import { readReference, ReferenceEditor, referenceError } from "./reference.ts";
import { AppRoute, post, wire } from "./studio.ts";
import { Actions, Icon, IconButton } from "./ui.ts";
import { versionOf } from "./versions.ts";

export type Context = { projects: readonly Project[]; project: Project; designs: readonly Design[]; chats: readonly Chat[] };
export type Edit = { context: Context; action: "name" | "delete" | "part" | "sizes" | "design" | "chat" | "note"; index: number };
export const projectLink = (id: string, view?: string, pin?: string) =>
	AppRoute.Project.href({ params: { id }, search: { ...(view && { view }), ...(pin !== undefined && { pin }) } });

export function fitLabel(test: FitTest) {
	const choice = test.result?.choice;
	const index = choice ? ["A", "B", "C"].indexOf(choice) : -1;
	const result = index >= 0 ? choice + " fit · " + test.widths[index] + " mm" : choice ? "None fit" : "Untested";
	return fitName(test) + " · " + result + " · v" + test.version;
}

const library = ({ projects }: Context) => projects.flatMap((p) => p.parts.map((item) => ({ item, project: p.name })));
const rank = (holder: Project | undefined) => (!holder ? 0 : onlyDesign(holder) ? 1 : 2);
/**
 * Each design at the version it is on, whichever that comes to be, and then at each version to keep it at. What can be
 * added is in no project, or then a one-off, or last in a bigger project. The last two are moved or copied here.
 */
const versions = ({ context: { designs, project, projects }, index }: Edit) =>
	designs
		.map((d) => ({ d, isHere: holdersOf([project], d.id).length > 0, holder: holdersOf(projects, d.id).find(({ id }) => id !== project.id) }))
		.filter(({ isHere, holder }) => (index < 0 ? !isHere : isHere || !holder))
		.map(({ d, isHere, holder }) => ({ d, holder: isHere ? undefined : holder }))
		.sort((a, b) => rank(a.holder) - rank(b.holder))
		.flatMap(({ d, holder }) => [{ d, v: versionOf(d), follows: true, holder }, ...(holder ? [] : d.versions.map((v) => ({ d, v, follows: false, holder })))])
		.filter(
			({ d, v, follows }) =>
				!project.designs.some((other, i) => i !== index && other.design === d.id && (follows ? other.follows : !other.follows && other.version === v.number)),
		);

/** Whether the design at `index` is nowhere else, so that taking it out has to give it a project of its own. */
const isLast = ({ context: { designs, project, projects }, index }: Edit) => {
	const link = project.designs[index];
	return (
		!!link &&
		designs.some(({ id }) => id === link.design) &&
		!project.designs.some((other, i) => i !== index && other.design === link.design) &&
		holdersOf(projects, link.design).length < 2
	);
};

const LastLink = Html.ref("LastSupplierLink", "input");
const Problem = Html.ref("ProjectError", "p");
const copies = (holder: Project, picked: boolean | undefined) => picked ?? !onlyDesign(holder);

const Message = UiSchema.TaggedEnum({
	Cancel: {},
	Remove: {},
	AddLink: {},
	Template: { template: Schema.String },
	Version: { version: Schema.Number },
	/** Whether a design of another project is copied here, or moved. */
	Copying: { copy: Schema.Boolean },
	FoundShared: { shared: Shared },
	/** The brief or the note, which are the dialog's own to keep while they are written. */
	Typed: { text: Schema.String },
	Uploading: { busy: Schema.Boolean },
	Submit: { fields: wire<Html.SubmitPayload["fields"]>() },
	Failed: { error: Schema.String },
	Saved: { destination: Schema.NullOr(Schema.String) },
});
const Events = UiSchema.TaggedEnum({ Closed: { destination: Schema.NullOr(Schema.String) } });
const Save = Command.make("SaveProject", { args: { draft: wire<Project>(), deleting: Schema.Boolean } }, ({ draft, deleting }) =>
	Effect.tryPromise({
		try: async (signal) => {
			if (deleting) {
				await post("projects/delete", { id: draft.id, revision: draft.revision, designs: true }, signal);
				return "";
			}
			const saved = await post<Project>("projects", draft, signal);
			return draft.id ? null : saved.id;
		},
		catch: (error) => (error as Error).message,
	}).pipe(Effect.match({ onSuccess: (destination) => Message.Saved({ destination }), onFailure: (error) => Message.Failed({ error }) })),
);

const Place = Command.make("PlaceInProject", { args: { placement: wire<Placement>() } }, ({ placement }) =>
	placeDesign(placement).pipe(Effect.match({ onSuccess: () => Message.Saved({ destination: null }), onFailure: (error) => Message.Failed({ error }) })),
);
const Find = Command.make("FindShared", {}, () => findShared.pipe(Effect.map((shared) => Message.FoundShared({ shared }))));

export const ProjectEditor = Html.component({
	name: "ProjectEditor",
	props: Schema.Struct({ edit: wire<Edit>() }),
	model: Schema.Struct({
		template: Schema.String,
		links: Schema.Number,
		version: Schema.Number,
		/** Until the person picks one, a one-off is moved, and a design of a bigger project copied. */
		copy: Schema.UndefinedOr(Schema.Boolean),
		shared: Shared,
		text: Schema.String,
		removing: Schema.Boolean,
		saving: Schema.Boolean,
		uploading: Schema.Boolean,
		error: Schema.String,
	}),
	message: Message,
	events: Events,
	restore: false,
}).make({
	init: ($) => {
		const { edit } = $.props;
		const {
			context: { project },
			index,
			action,
		} = edit;
		const pin = project.designs[index];
		const version =
			action === "design" && pin
				? versions(edit).findIndex(({ d, v, follows }) => d.id === pin.design && (pin.follows ? follows : !follows && v.number === pin.version))
				: 0;
		const next = $.set({
			template: "",
			links: project.parts[index]?.links?.length ?? 0,
			version: Math.max(0, version),
			copy: undefined,
			shared: [],
			text: (action === "note" ? project.notes?.[index]?.text : project.brief) ?? "",
			removing: false,
			saving: false,
			uploading: false,
			error: "",
		});
		return action === "design" && !pin ? next.run(Find.make()) : next;
	},
	update: {
		Cancel: ($) => ($.model.saving ? $.model : $.emit(Events.Closed({ destination: null }))),
		Remove: ($) => $.evolve({ removing: true, uploading: false, error: "" }),
		AddLink: ($) => $.evolve({ links: $.model.links + 1 }).run(HtmlCommand.Focus.make({ ref: LastLink }).pipe(Command.asNoop)),
		Template: ($, { template }) => {
			const part = template && library($.props.edit.context)[Number(template)]?.item;
			return $.evolve({ template, links: part ? (part.links?.length ?? 0) : 0, uploading: false, error: "" });
		},
		Version: ($, { version }) => $.evolve({ version, copy: undefined }),
		Copying: ($, { copy }) => $.evolve({ copy }),
		FoundShared: ($, { shared }) => $.evolve({ shared }),
		Typed: ($, { text }) => $.evolve({ text }),
		Uploading: ($, { busy }) => $.evolve({ uploading: busy }),
		Submit: ($, { fields }) => {
			const { action, index, context } = $.props.edit;
			const { saving, uploading, removing } = $.model;
			if (saving || uploading) return $.model;
			const draft = structuredClone(context.project);
			if (removing && action === "design" && isLast($.props.edit))
				return $.evolve({ saving: true, error: "" }).run(Place.make({ placement: { design: draft.designs[index]!.design, project: "" } }));
			if (removing) (action === "part" ? draft.parts : action === "note" ? (draft.notes ?? []) : draft.designs).splice(index, 1);
			else if (action === "name") {
				draft.name = fields.name.trim();
				draft.brief = $.model.text.trim();
			} else if (action === "note") {
				const text = $.model.text.trim();
				const before = draft.notes?.[index];
				if (!text) return $.model;
				// A note the person wrote or changed is theirs, whoever kept it first.
				if (before?.text !== text) (draft.notes ??= [])[index >= 0 ? index : draft.notes.length] = { id: before?.id ?? newId(), text, source: "You wrote" };
			} else if (action === "chat") {
				if (index >= 0) draft.chats.splice(index, 1);
				else if (fields.chat) draft.chats.push(fields.chat);
				else return $.model;
			} else if (action === "design") {
				const choice = versions($.props.edit)[$.model.version];
				if (!choice) return $.model;
				if (choice.holder) {
					const placement = { design: choice.d.id, project: draft.id, ...(copies(choice.holder, $.model.copy) && { copy: true }) };
					return $.evolve({ saving: true, error: "" }).run(Place.make({ placement }));
				}
				draft.designs[index >= 0 ? index : draft.designs.length] = {
					design: choice.d.id,
					version: choice.v.number,
					...(choice.follows && { follows: true }),
					requirement: fields.requirement.trim(),
					...(!choice.follows && fields.fit && { fit: fields.fit }),
				};
			} else if (action === "sizes") {
				const part = draft.parts[index]!;
				const typed = sizesOf(part.reference!).flatMap(({ name }, i) =>
					fields[`size${i}`] ? [{ name, value: Number(fields[`size${i}`]), by: "you" as const }] : [],
				);
				if (!typed.length) return $.emit(Events.Closed({ destination: null }));
				part.reference = withSizes(part.reference!, typed);
				const error = sizeProblem(part.reference);
				if (error) return $.evolve({ error }).run(HtmlCommand.ScrollIntoView.make({ ref: Problem }).pipe(Command.asNoop));
			} else if (action === "part") {
				const before = draft.parts[index]?.reference ?? ($.model.template ? library(context)[Number($.model.template)]?.item.reference : undefined);
				const typed = readReference(fields, before);
				const error = typed && referenceError(typed);
				if (error) return $.evolve({ error }).run(HtmlCommand.ScrollIntoView.make({ ref: Problem }).pipe(Command.asNoop));
				const reference = typed && edited(before, typed);
				const [url = "", ...links] = Array.from({ length: $.model.links + 1 }, (_, i) => fields[`url${i}`].trim()).filter(Boolean);
				const cost = fields.cost.trim();
				draft.parts[index >= 0 ? index : draft.parts.length] = {
					id: draft.parts[index]?.id ?? newId(),
					name: fields.name.trim(),
					variant: fields.variant.trim(),
					source: fields.source.trim(),
					url,
					...(links.length && { links }),
					...(cost && { cost }),
					quantity: Number(fields.quantity),
					owned: fields.status === "owned",
					...(reference && { reference }),
				};
			}
			return $.evolve({ saving: true, error: "" }).run(Save.make({ draft, deleting: action === "delete" }));
		},
		Failed: ($, { error }) => $.evolve({ saving: false, error }).run(HtmlCommand.ScrollIntoView.make({ ref: Problem }).pipe(Command.asNoop)),
		Saved: ($, { destination }) => $.emit(Events.Closed({ destination })),
	},
	view: (h, { template, links, version, copy: picked, shared, text, removing, saving, uploading, error }) => {
		const { action, index, context } = h.props.edit;
		const { project, chats } = context;
		const editing = index >= 0;
		const leaving = removing && action === "design" && isLast(h.props.edit);
		const nameOf = (id: string) => context.designs.find((d) => d.id === id)?.name ?? "Deleted design";
		const title = {
			name: project.id ? "Edit project" : "New project",
			delete: `Delete ${project.name}?`,
			sizes: project.parts[index]?.name ?? "Sizes",
			part: editing ? "Edit part" : "Add part",
			design: leaving ? `Take ${nameOf(project.designs[index]!.design)} out?` : editing ? "Edit design" : "Add design",
			chat: editing ? "Take the chat out?" : "Add chat",
			note: editing ? "Edit note" : "Add note",
		}[action];
		const options = action === "design" ? versions(h.props.edit) : [];
		const chosen = options[version]?.holder;
		const copy = !!chosen && copies(chosen, picked);
		const submit = removing
			? leaving
				? "Take out"
				: "Remove"
			: action === "delete"
				? "Delete project"
				: !project.id
					? "Create project"
					: action === "chat" && editing
						? "Take out"
						: action === "sizes"
							? "Save sizes"
							: chosen
								? copy
									? "Make copy"
									: "Move"
								: "Save";
		const available = action === "chat" ? chats.filter((c) => !project.chats.includes(c.id)) : [];
		const empty = !removing && ((action === "design" && !options.length) || (action === "chat" && !editing && !available.length));
		const input = (name: string, value = "", maxlength = 120) => h.input.attrs({ name, value, maxlength: String(maxlength) });
		const option = (value: string, text: string) =>
			h.option
				.key("option-" + value)
				.attr("value", value)
				.children(text);
		const fields = () => {
			if (leaving) {
				const { design } = project.designs[index]!;
				const parts = placingNote(context.projects, { design, project: "" });
				return h.p(`It gets a project of its own. ${parts}`);
			}
			if (removing) return h.p("Remove this item from the project?");
			if (action === "name")
				return [
					h.label.children("Project name", input("name", project.name).attr("required", "")),
					h.label.children(
						"What is it, and for whom?",
						h.textarea
							.attrs({ maxlength: "300", rows: "3", placeholder: "Six real keys for small hands." })
							.value(text)
							.on("input", ({ value }) => Message.Typed({ text: value })),
					),
				];
			if (action === "note")
				return h.label.children(
					"Note",
					h.textarea
						.attrs({ maxlength: "240", rows: "3", required: "", placeholder: "A size, a decision, a plan for later." })
						.value(text)
						.on("input", ({ value }) => Message.Typed({ text: value })),
				);
			if (action === "delete") return h.p(deletingNote(context.projects, context.designs, project));
			if (action === "chat")
				return editing
					? h.p("It stays in Chats. The agent no longer starts it from this project.")
					: empty
						? h.p("Every chat is in this project already.")
						: h.label.children("Chat", h.select.attr("name", "chat").children(available.map((c) => option(c.id, c.title))));
			if (action === "sizes") {
				const { reference, source, name } = project.parts[index]!;
				return [
					PartDrawing(h, reference!, name),
					h.p.class("meta").children("Measure yours where it has to fit. A design saved before keeps its shape until you ask for a new version."),
					h.div.class("part-sizes").children(
						sizesOf(reference!).map(({ name, value, by }, i) =>
							h.label.key(name).children(
								h.span.children(h.strong(name), h.span.class("meta").children(vouchedBy(by))),
								h.span.class("part-size-value").children(`${value} mm`, by === "you" && Icon(h, "check")),
								h.input.attrs({
									type: "number",
									name: `size${i}`,
									// Where something sits, or how far it stands out, may be nothing. A length can't.
									min: /( [XY]|side|underside|out)$/.test(name) ? "0" : "0.01",
									max: "10000",
									step: "any",
									inputmode: "decimal",
									placeholder: "Measure",
									"aria-label": `${name}, measured in mm`,
								}),
							),
						),
					),
					source &&
						h.p
							.class("meta part-source")
							.children(
								"Source: ",
								/^https:\/\/\S+$/.test(source)
									? h.a.attrs({ href: source, target: "_blank", rel: "external noopener noreferrer" }).children(new URL(source).hostname)
									: source,
							),
				];
			}
			if (action === "design") {
				const choice = options[version];
				if (!choice) return h.p(context.designs.length ? "Every design is in this project already." : "There are no designs yet.");
				const pin = project.designs[index];
				const fits = choice.follows ? [] : (choice.d.fits?.filter((t) => t.version === choice.v.number || t.result?.version === choice.v.number) ?? []);
				const warning = !editing && sharedNote(project, shared);
				const placing = placingNote(context.projects, { design: choice.d.id, project: project.id, copy });
				return [
					h.label.children(
						"Design",
						h.select
							.value(String(version))
							.on("change", ({ value }) => Message.Version({ version: Number(value) }))
							.children(
								options.map(({ d, v, follows, holder }, i) =>
									option(
										String(i),
										d.name + (holder ? (onlyDesign(holder) ? "" : ` · in ${holder.name}`) : follows ? " · main version" : ` · keep at v${v.number}`),
									),
								),
							),
					),
					choice.holder &&
						ToggleGroup(h, {
							key: "how",
							props: { value: [copy ? "copy" : "move"], items: [{ value: "copy" }, { value: "move" }] },
							onEmit: ({ value: [value] }) => (value ? Message.Copying({ copy: value === "copy" }) : undefined),
							view: (group) =>
								group
									.root(h.div.class("choice").attr("aria-label", "Copy or move it"))
									.children(
										group.item({ element: h.button.key("copy").attr("type", "button"), value: "copy" }).children("Copy"),
										group.item({ element: h.button.key("move").attr("type", "button"), value: "move" }).children("Move"),
									),
						}),
					choice.holder
						? !!placing && h.p.key("note").children(placing)
						: h.label.key("requirement").children("What it must do", input("requirement", pin?.requirement, 500).attr("placeholder", "What needs to fit?")),
					warning && h.p.class("warning").children(Icon(h, "alert"), h.span(warning)),
					!choice.follows &&
						h.label.children(
							"Fit test",
							h.select
								.key(String(version))
								.attr("name", "fit")
								.disabled(!fits.length)
								.children(
									option("", "No test linked"),
									fits.map((test) =>
										h.option
											.key(test.id)
											.attrs({ value: test.id, selected: test.id === pin?.fit ? "" : undefined })
											.children(fitLabel(test)),
									),
								),
						),
				];
			}
			const items = editing ? [] : library(context);
			const part = editing ? project.parts[index] : template ? items[Number(template)]?.item : undefined;
			return [
				!!items.length &&
					h.label.children(
						"Start from",
						h.select
							.value(template)
							.on("change", ({ value }) => Message.Template({ template: value }))
							.children(
								option("", "New part"),
								items.map(({ item, project }, i) => option(String(i), [item.name, item.variant, project].filter(Boolean).join(" · "))),
							),
					),
				h.label.children("Part name", input("name", part?.name).attr("required", "")),
				h.label.children("Exact variant", input("variant", part?.variant)),
				h.label
					.class("short-field")
					.children(
						"Quantity",
						input("quantity", String(project.parts[index]?.quantity ?? 1), 4).attrs({ type: "number", required: "", min: "1", max: "9999" }),
					),
				h.label
					.class("short-field")
					.children(
						"Status",
						h.select
							.attr("name", "status")
							.children(
								option("needed", "Needed"),
								h.option.attrs({ value: "owned", selected: project.parts[index]?.owned ? "" : undefined }).children("Owned"),
							),
					),
				h.label.class("short-field").children("Estimated unit cost", input("cost", part?.cost, 60).attr("placeholder", "e.g. 2.50 EUR")),
				h.label.class("short-field").children("Where the sizes come from", input("source", part?.source, 500).attr("placeholder", "Datasheet, calipers…")),
				...Array.from({ length: links + 1 }, (_, i) => {
					const link = input(`url${i}`, i ? part?.links?.[i - 1] : part?.url, 2048).attrs({ type: "url", placeholder: "https://…" });
					return h.label.key(`url${i}`).children(i ? `Supplier link ${i + 1}` : "Supplier link", i === links ? link.ref(LastLink) : link);
				}),
				links < 5 &&
					h.button
						.class("text-button")
						.attr("type", "button")
						.on("click", () => Message.AddLink())
						.children("Add supplier link"),
				ReferenceEditor(h, {
					key: `reference-${template}`,
					props: {
						initial: part?.reference,
						designs: [...new Set(project.designs.map((link) => link.design))].map((id) => ({
							id,
							name: nameOf(id),
						})),
						design: designOf(project, part?.reference),
					},
					onEmit: { Uploading: (e) => Message.Uploading(e) },
				}),
			];
		};
		return h.dialog
			.class("project-editor")
			.attr("aria-label", title)
			.modal(true)
			.on("cancel", () => Message.Cancel())
			.on("close", () => Message.Cancel())
			.children(
				h.form
					.on("submit", ({ fields }) => Message.Submit({ fields }))
					.children(
						h.div
							.class("card-head")
							.children(
								h.h2.class(action !== "sizes" && "tag").children(title),
								!removing &&
									editing &&
									(action === "design" || action === "part" || action === "note") &&
									IconButton(h, { icon: "trash", label: "Remove", disabled: saving, onPress: Message.Remove() }),
							),
						h.div
							.key(`fields-${template}`)
							.class("project-fields", action === "part" && "part-fields")
							.children(fields()),
						h.p.ref(Problem).class("note-error").attr("role", "alert").children(error),
						h.footer.children(
							Actions(
								h,
								!empty &&
									h.button
										.class("button", (removing && !leaving) || action === "delete" ? "danger" : "primary")
										.attr("type", "submit")
										.disabled(saving || uploading)
										.children(submit),
								h.button
									.class("button")
									.attr("type", "button")
									.disabled(saving)
									.on("click", () => Message.Cancel())
									.children("Cancel"),
							),
						),
					),
			);
	},
});
