// The page of one print, whether it waits for an answer, was only sliced, or ended long ago: what it looks like, then what
// it is called and how it stands, then what can be done, then its details.
import { Schema, type Scope } from "effect";
import { UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToggleGroup } from "effect/ui/kit";
import type { Mode, Sliced } from "../../src/api.ts";
import type { Subject } from "../../src/design-name.ts";
import { Layers } from "./layers.ts";
import { AppRoute, type Message, type StudioModel } from "./studio.ts";
import { DesignPicture, Icon } from "./ui.ts";

type H = Html.H<typeof Message.Type>;

const MODE_NAMES: Record<Mode, string> = { prototype: "Prototype", standard: "Standard", production: "Production" };

const VIEWS = { photo: "Photo", design: "Design", layers: "Layers" } as const;
const LookView = Schema.Literals(["photo", "design", "layers"]);
const LookMessage = UiSchema.TaggedEnum({ Picked: { view: LookView } });

/** One picture at a time of the same print. The layers are read when they are first looked at, and then keep their place. */
const Look = Html.component({
	name: "PrintLook",
	props: Schema.Struct({
		name: Schema.String,
		photo: Schema.NullOr(Schema.String),
		picture: Schema.NullOr(Schema.String),
		/** The design's page. */
		href: Schema.NullOr(Schema.String),
		gcode: Schema.NullOr(Schema.String),
	}),
	model: Schema.Struct({ picked: Schema.NullOr(LookView), hasLayers: Schema.Boolean }),
	message: LookMessage,
	restore: false,
}).make({
	init: () => ({ picked: null, hasLayers: false }),
	update: { Picked: ($, { view }) => $.evolve({ picked: view, hasLayers: $.model.hasLayers || view === "layers" }) },
	view: (h, { picked, hasLayers }) => {
		const { name, photo, picture, href, gcode } = h.props;
		const views = (["photo", "design", "layers"] as const).filter((view) => ({ photo, design: picture, layers: gcode })[view] !== null);
		const shown = views.find((view) => view === picked) ?? views[0];
		return h.div.class("print-look").children(
			shown === "photo" && h.img.key("photo").class("print-photo").attrs({ src: photo!, alt: "What the printer’s camera saw at the end of the print" }),
			shown === "design" &&
				(href === null
					? h.div.key("design").children(DesignPicture(h, picture))
					: h.a
							.key("design")
							.class("design-lead")
							.attrs({ href, "aria-label": `Open design: ${name}` })
							.children(DesignPicture(h, picture), h.span.class("button").attr("aria-hidden", "true").children(Icon(h, "designs"), "Open in 3D"))),
			views.length > 1 &&
				ToggleGroup(h, {
					key: "views",
					props: { value: [shown!], items: views.map((value) => ({ value })) },
					onEmit: ({ value: [value] }) => {
						const view = views.find((view) => view === value);
						return view && LookMessage.Picked({ view });
					},
					view: (group) =>
						group
							.root(h.div.class("choice").attr("aria-label", "What to look at"))
							.children(views.map((value) => group.item({ element: h.button.key(value), value }).children(VIEWS[value]))),
				}),
			gcode !== null &&
				(hasLayers || shown === "layers") &&
				h.div
					.key("layers")
					.class("print-layers")
					.attr("hidden", shown === "layers" ? undefined : "")
					.children(Layers(h, { key: gcode, props: { gcode } })),
		);
	},
});

type Part = View.Content<typeof Message.Type, Scope.Scope> | string | false | null | undefined;
type Fact = readonly [label: string, value: Part];
const facts = (h: H, look: string, all: readonly Fact[]) => {
	const known = all.filter(([, value]) => value);
	return known.length > 0 && h.dl.class(look).children(known.map(([label, value]) => h.div.key(label).children(h.dt(label), h.dd(value))));
};

/** How a print's file was sliced, for its details. `filament` is what the page already says about it. */
export const slicedFacts = (sliced: Sliced | undefined, filament?: string | null): Fact[] => [
	["Quality", sliced?.mode && MODE_NAMES[sliced.mode]],
	["Filament profile", sliced && sliced.filament !== filament && sliced.filament],
	["Printer profile", sliced?.profile],
];

/** The G-code of the file actually attached to the print. `sliced` is for one that left the recent slicings. */
export const slicedFile = ({ slices }: StudioModel, fileId: number | undefined, sliced: Sliced | undefined) => {
	const from = fileId === undefined ? undefined : (slices.find(({ libraryFileId }) => libraryFileId === fileId) ?? sliced);
	return from && { gcode: `api/gcode/${fileId}`, sliced: from };
};

export const gcodeLink = (h: H, gcode: string, name: string) =>
	h.a.attrs({ href: gcode, download: `${name.replace(/(?:\.gcode)?\.\w+$/, "")}.gcode` }).children(Icon(h, "download"), "G-code");

export const printPage = (
	h: H,
	{
		subject: { name, plate, design, picture, isDeleted },
		...print
	}: {
		id: string;
		label: string;
		subject: Subject;
		/** The designs are still loading, so its picture may follow. */
		isLoading: boolean;
		photo?: string | null | undefined;
		gcode?: string | null | undefined;
		state: string;
		status?: Part;
		/** How it stands: progress, or how it ended. */
		news: readonly Part[];
		/** What decides whether to print it. */
		essentials: readonly Fact[];
		/** What can be done with it. */
		next: readonly Part[];
		details: readonly Fact[];
		foot?: Part;
	},
) => {
	const { photo = null, gcode = null } = print;
	const details = facts(h, "print-details", print.details);
	// The plate has its own line here, so the title is the design's.
	const title = plate && name.endsWith(` · ${plate}`) ? name.slice(0, -` · ${plate}`.length) : name;
	return h.section
		.key(print.id)
		.class("print-page")
		.attrs({ "aria-label": print.label, "data-status": print.state })
		.children(
			print.isLoading
				? h.div.class("print-look").attrs({ "aria-busy": "true", "aria-label": "Loading the design" }).children(DesignPicture(h, null))
				: (photo !== null || picture !== null || gcode !== null) &&
						Look(h, {
							key: print.id,
							props: {
								name,
								photo,
								picture,
								href: design && AppRoute.Design.href({ params: { id: design.id }, search: { v: design.version, plate: design.plate } }),
								gcode,
							},
						}),
			h.div
				.class("print-about")
				.children(
					h.header.children(
						h.div.children(
							h.h2(title),
							plate && h.p.class("meta").children(/^Plate \d+$/.test(plate) ? plate : `Plate: ${plate}`),
							isDeleted && h.p.class("meta").children("Its design was deleted."),
						),
						print.status,
					),
					print.news,
					facts(h, "print-essentials", print.essentials),
					print.next,
					(details || print.foot) && h.div.class("print-more").children(h.h3("Details"), details, print.foot),
				),
		);
};
