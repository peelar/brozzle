// The designs of a chat. Each request of the person has one card for a design, which every save and change of the agent updates.
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button } from "effect/ui/kit";
import type { ChatEntry, Design, Draft, GoRequest, Paint, PlateArea, Project, Visual } from "../../src/api.ts";
import { changesSince, groupsOf } from "../../src/bodies.ts";
import { subjectOf } from "../../src/design-name.ts";
import { colorsOf } from "./apart.ts";
import { boughtIn } from "./bought-parts.ts";
import { ReloadPreview } from "./designs.ts";
import { instructionsLink } from "./instructions.ts";
import { liveModel, ModelView, PreviewFailure } from "./model-view.ts";
import { projectLink } from "./project-editor.ts";
import type { Parts } from "./parts-view.ts";
import { type Look, lookOf, sceneFacts, SceneView, whereIn } from "./scene.ts";
import { AppRoute, type Result, wire } from "./studio.ts";
import { DesignPicture, Icon, IconButton, NotMet, size, Warnings, resizedNote } from "./ui.ts";
import { VersionSteps, versionOf } from "./versions.ts";

type Saved = NonNullable<Result["saved"]>;
type Guide = Extract<Visual, { kind: "instructions" }>;
type ProjectSave = Extract<Visual, { kind: "project" }>;
type InUse = Extract<Visual, { kind: "scene" }>;

export type DesignCard = {
	/** The same from the first shape to the last save, so that the 3D view and its camera stay. */
	key: string;
	saved?: Saved;
	/** The first version its request saved. What came before that is what the request changed. */
	first?: number;
	/** The picture its last save left in the chat, for a design that was deleted since. */
	picture?: string | undefined;
	isLive: boolean;
	/** The newest design of the chat is large and in 3D, the others are small. */
	isOpen: boolean;
	/** What the agent said on the way to the last save. */
	remarks: string[];
	guides: Guide[];
	projects: ProjectSave[];
	/** The picture in use that the request asked for. */
	inUse?: InUse;
};
export type DesignCards = {
	/** By the entry they follow. */
	after: ReadonlyMap<string, readonly DesignCard[]>;
	/** By entry, what a card shows in its place: ids of calls, addresses of pictures, and `WORDS`. */
	taken: ReadonlyMap<string, ReadonlySet<string>>;
};
export const WORDS = "words";

const CHANGING = new Set(["new_design", "open_design", "call_command", "batch", "set_colors"]);
const PICTURE = /!\[[^\]]*\]\((api\/images\/(\d+)\/\d+)\)/g;
export const withoutPictures = (text: string, taken: ReadonlySet<string>) => text.replace(PICTURE, (all, url: string) => (taken.has(url) ? "" : all));

/** The version a call saved. Older chats have it only in the words of the result. */
function savedBy(name: string | undefined, { saved, isError, text }: Result): Saved | undefined {
	if (saved || isError || name !== "save_version") return saved;
	try {
		const { design_id: design, version, size_mm: size } = JSON.parse(text) as Record<string, unknown>;
		return typeof design === "string" && typeof version === "number" && Array.isArray(size) ? { design, version, size: size as number[] } : undefined;
	} catch {
		return undefined;
	}
}

/** The person answered with something that shapes the design. Skipping, or closing without a drawing, asks for nothing. */
const isWish = (name: string | undefined, { isError, text, pictures }: Result) =>
	!isError &&
	((name === "ask_choice" && text.startsWith("The user chose ")) ||
		(name === "ask_markup" && pictures.length > 0) ||
		(name === "ask_dimensions" && !text.startsWith("The user skipped ")));

type Work = Omit<DesignCard, "isOpen" | "remarks"> & { start: number; end: number; changes: number };

/** `live` is the open design while the agent changes it. `showsColors` says whether the card shows a saved version in its colors. */
export function designCards(entries: readonly ChatEntry[], live: Draft | null, showsColors: (saved: Saved) => boolean = () => false): DesignCards {
	const after = new Map<string, DesignCard[]>();
	const taken = new Map<string, Set<string>>();
	const take = (index: number, what: string) => {
		const { id } = entries[index]!;
		if (!taken.has(id)) taken.set(id, new Set());
		taken.get(id)!.add(what);
	};
	const calls = new Map<string, { name: string; args: unknown; index: number }>();
	/** Pictures of the whole design from the card's own side, by how many changes came before them. */
	const shots = new Map<string, number>();
	let changes = 0;
	/** The last change was a look inside, which the card doesn't show. */
	let isCut = false;
	/** The agent gave bodies colors, which the card may not show. */
	let isColored = false;
	const colored = new Set<string>();
	let isAnswered = false;
	let newest: Work | undefined;

	let turn = { id: "", from: 0 };
	let works: Work[] = [];
	let visuals: { index: number; call: string; visual: Guide | ProjectSave }[] = [];
	/** Where the changes that aren't saved yet began, and the last of them. */
	let begun: number | undefined;
	let changed = 0;
	const turns: { works: Work[]; from: number; to: number }[] = [];
	const add = (start: number): Work => {
		const work = { key: `design-${turn.id}-${works.length}`, isLive: false, guides: [], projects: [], start, end: start, changes: -1 };
		works.push(work);
		return work;
	};
	const finish = (to: number) => {
		for (const { index, call, visual } of visuals) {
			const work = visual.kind === "project" ? (works.length === 1 ? works[0] : undefined) : works.find(({ saved }) => saved?.design === visual.design);
			if (!work) continue;
			take(index, call);
			// One made again takes the place of the one before.
			if (visual.kind === "project")
				work.projects = [...work.projects.filter(({ id, assembly }) => id !== visual.id || !assembly !== !visual.assembly), visual];
			else work.guides = [...work.guides.filter(({ version }) => version === visual.version), visual];
		}
		if (works.length) turns.push({ works, from: turn.from, to });
	};
	const begin = (id: string, from: number) => {
		finish(from);
		turn = { id, from };
		works = [];
		visuals = [];
		begun = undefined;
	};

	for (const [index, entry] of entries.entries()) {
		if (entry.type === "assistant") {
			for (const part of entry.parts) {
				if (part.type !== "call") continue;
				calls.set(part.id, { name: part.name, args: part.args, index });
				if (!CHANGING.has(part.name)) continue;
				changes++;
				const args = JSON.stringify(part.args ?? null);
				isCut = /section|opacity|visib/i.test(args);
				isColored = !/^(new|open)_design$/.test(part.name) && (isColored || part.name === "set_colors" || /"appearance\./.test(args));
				begun ??= index;
				changed = index;
			}
			isAnswered = !entry.parts.some(({ type }) => type === "call");
		} else if (entry.type === "result") {
			const call = calls.get(entry.callId);
			if (call?.name === "screenshot") {
				const { view = "iso", camera, labels } = (call.args ?? {}) as Record<string, unknown>;
				if (!entry.isError && !isCut && !camera && !labels && (view === "iso" || view === "home")) {
					shots.set(entry.id, changes);
					if (isColored) colored.add(entry.id);
				}
			}
			const at = call?.index ?? index;
			const saved = savedBy(call?.name, entry);
			if (saved) {
				newest = works.find((work) => work.saved?.design === saved.design) ?? add(begun ?? at);
				newest.first ??= saved.version;
				Object.assign(newest, { saved, picture: entry.pictures[0], end: at, changes });
				begun = undefined;
				if (call) take(at, entry.callId);
			}
			if (call && (entry.visual?.kind === "instructions" || (entry.visual?.kind === "project" && !entry.visual.part)))
				visuals.push({ index: at, call: entry.callId, visual: entry.visual });
			if (call && entry.visual?.kind === "scene") {
				const { visual } = entry;
				// A picture is asked for on its own too. The design then moves to that answer, in one large card as ever.
				newest = works.find((work) => work.saved?.design === visual.design) ?? add(at);
				newest.saved ??= { design: visual.design, version: visual.version, size: [] };
				newest.inUse = visual;
				take(at, entry.callId);
			}
			if (isWish(call?.name, entry)) begin(entry.id, index);
		}
		// News, such as a finished print, may also come while the agent works, and then it goes on with the same request.
		else if (entry.type !== "event" || isAnswered) begin(entry.id, index);
	}
	if (live && entries.length) {
		newest = works.find(({ saved }) => saved && saved.design === live.base?.id) ?? add(begun ?? entries.length - 1);
		newest.isLive = true;
		if (begun !== undefined) newest.end = Math.max(newest.end, changed);
	}
	finish(entries.length);

	for (const { works, from, to } of turns) {
		const remarks = new Map<Work, string[]>(works.map((work) => [work, []]));
		for (let index = from; index < to; index++) {
			const entry = entries[index]!;
			if (entry.type !== "assistant") continue;
			const words = entry.parts.flatMap((part) => (part.type === "text" ? [part.text] : []));
			for (const [, url, shot] of words.join("\n").matchAll(PICTURE))
				if (shots.has(shot!) && works.some((work) => work.changes === shots.get(shot!) && (!colored.has(shot!) || (work.saved && showsColors(work.saved)))))
					take(index, url!);
			const work = works.find(({ start, end }) => index > start && index <= end);
			if (!work || !words.length) continue;
			take(index, WORDS);
			const said = withoutPictures(words.join("\n\n"), taken.get(entry.id)!).trim();
			if (said) remarks.get(work)!.push(said);
		}
		for (const work of works) {
			const { id } = entries[work.start]!;
			after.set(id, [...(after.get(id) ?? []), { ...work, isOpen: work === newest, remarks: remarks.get(work)! }]);
		}
	}
	return { after, taken };
}

const ViewMessage = UiSchema.TaggedEnum({
	Failed: { failure: PreviewFailure },
	Retried: { stl: Schema.String },
	Switched: { inUse: Schema.Boolean },
	SceneFailed: {},
	Pulled: { isApart: Schema.Boolean },
});

/** The design in 3D, or its picture and a way to try again. With a `look` it also shows like a photo. */
const DesignView = Html.component({
	name: "DesignView",
	props: Schema.Struct({
		stl: Schema.NullOr(Schema.String),
		steps: Schema.optional(Schema.Array(Schema.String)),
		plates: Schema.optional(wire<readonly PlateArea[]>()),
		paint: Schema.optional(wire<readonly Paint[]>()),
		label: Schema.String,
		still: Schema.NullOr(Schema.String),
		look: Schema.optional(wire<Look>()),
		/** The parts of a design that has several. */
		parts: Schema.optional(wire<Omit<Parts, "isApart">>()),
		/** Starts like a photo, because the agent made a scene of what shows. */
		inUse: Schema.Boolean,
	}),
	model: Schema.Struct({
		failure: Schema.NullOr(PreviewFailure),
		fresh: Schema.NullOr(Schema.String),
		reloading: Schema.Boolean,
		/** What the person switched to. */
		inUse: Schema.NullOr(Schema.Boolean),
		isApart: Schema.Boolean,
	}),
	message: ViewMessage,
	restore: false,
}).make({
	init: () => ({ failure: null, fresh: null, reloading: false, inUse: null, isApart: true }),
	update: {
		Failed: ($, { failure }) => $.evolve({ failure }),
		Switched: ($, { inUse }) => $.evolve({ inUse }),
		// Nobody switched to it, so the model shows instead, or else a picture of it.
		SceneFailed: ($) => ($.model.inUse === null ? $.evolve({ inUse: false }) : $.model),
		Pulled: ($, { isApart }) => $.evolve({ isApart }),
		Retried: ($, { stl }) =>
			$.model.failure?.reason === "viewer" ? $.evolve({ reloading: true }).run(ReloadPreview.make()) : $.evolve({ failure: null, fresh: stl }),
	},
	view: (h, { failure, fresh, reloading, inUse: chosen, isApart }) => {
		const { stl, steps, plates, paint, label, still, look, parts } = h.props;
		const inUse = !!look && (chosen ?? h.props.inUse);
		const isShown = stl === null || !failure || (failure.stl !== null && failure.stl !== stl);
		return h.div.children(
			inUse
				? SceneView(h, look, { label: label.replace(/in 3D$/, whereIn(look)), still: true, onFailed: ViewMessage.SceneFailed() })
				: isShown
					? ModelView(
							h,
							{
								stl,
								view: "chat",
								label,
								isInline: true,
								fresh: fresh === stl,
								...(steps && { steps }),
								plates,
								paint,
								...(parts && { parts: { ...parts, isApart } }),
								onFailed: (failure) => ViewMessage.Failed({ failure }),
							},
							[],
						).key("3d")
					: h.div
							.key("still")
							.class("model-view chat-design-still")
							.children(
								h.p.attr("role", "status").children("3D preview unavailable."),
								still !== null && h.img.key(still).attrs({ src: still, alt: label }),
								Button(h, { onPress: ViewMessage.Retried({ stl }), props: { disabled: reloading } })
									.class("text-button stage-retry")
									.children("Retry 3D"),
							),
			parts &&
				!inUse &&
				isShown &&
				Button(h, { onPress: ViewMessage.Pulled({ isApart: !isApart }) })
					.class("text-button stage-apart")
					.children(isApart ? "Put together" : "Take apart"),
			look &&
				IconButton(h, {
					icon: inUse ? "designs" : "photo",
					label: inUse ? "Show in 3D" : `Show ${whereIn(look)}`,
					onPress: ViewMessage.Switched({ inUse: !inUse }),
				}).class("stage-markup"),
		);
	},
});

/** `openDesign` is what the chat has open, and `designs` is null until they are loaded. */
export const designCard = <M>(
	h: Html.H<M>,
	{ saved: made, first, picture, isLive, isOpen, guides, projects, inUse }: DesignCard,
	{
		chat,
		openDesign,
		isBusy,
		designs,
		builds,
		onGo,
	}: {
		chat: string;
		openDesign: Draft | null;
		isBusy: boolean;
		designs: readonly Design[] | null;
		/** All projects, to find what was bought for the design. */
		builds: readonly Project[];
		onGo: (request: GoRequest) => M;
	},
) => {
	const live = isLive ? openDesign : null;
	// The newest card shows the version the design is on, once the list has the one its request saved.
	const listed =
		isOpen && !live && made ? designs?.find(({ id, versions }) => id === made.design && versions.some(({ number }) => number === made.version)) : undefined;
	const on = listed && versionOf(listed);
	const saved = on ? { design: made!.design, version: on.number, size: on.size } : made;
	const subject = saved && subjectOf(`${saved.design}-v${saved.version}`, { id: saved.design, version: saved.version }, designs);
	const base = openDesign?.base;
	// The list of designs follows a save a moment later. Until then the open design is the same shape.
	const isArriving = isBusy && !subject?.design && !!saved && base?.id === saved.design && base.version === saved.version;
	const isDeleted = !live && !isArriving && !!subject?.isDeleted;
	const design = subject?.design && designs?.find(({ id }) => id === saved?.design);
	const version = design && design.versions.find(({ number }) => number === saved?.version);
	const model = openDesign && (live || isArriving) ? liveModel(chat, openDesign) : null;
	const name = live ? live.name || "New design" : isArriving ? openDesign!.name : (design?.name ?? subject?.name ?? "");
	const { length } = live?.parameters ?? [];
	const meta = live
		? length
			? `Live, ${length} ${length === 1 ? "dimension" : "dimensions"}`
			: "Live"
		: isDeleted
			? "Its design was deleted."
			: [`v${saved!.version}`, version?.plates ? `${version.plates.length} plates` : (version ?? saved!).size.length > 0 && size((version ?? saved!).size)]
					.filter(Boolean)
					.join(" · ");
	const still = subject?.picture ?? picture ?? null;
	const words = h.span.class("job-link-text").children(h.strong(name), h.span.class("meta").children(meta));
	const isLarge = isOpen && !isDeleted;
	const scenes = (!isDeleted && design && design.scenes) || [];
	// Always of the version that shows: another one may have another shape.
	const look = isLarge && !live && design && version ? lookOf(design, version) : undefined;
	const pictured = look?.scene ?? scenes.find(({ id }) => id === inUse?.id);
	const found = model ? openDesign!.parts : version?.bodies;
	// The project's places are in the version it is on, which the agent works on from there.
	const shown = live ? base && { design: base.id, version: base.version } : saved;
	const own = builds.filter(({ designs }) => designs.some((link) => link.design === shown?.design && (link.follows || link.version === shown.version)));
	const build = own.find(({ chats }) => chats.includes(chat)) ?? own[0];
	// Laid out for printing, it shows as its instructions put it together.
	const guide = version && !model ? design?.instructions?.find((guide) => guide.version === version.number) : undefined;
	const placed = found?.map(({ name }) => guide?.parts.findIndex((part) => part.need === undefined && part.name === name) ?? -1);
	const { bought, missing, isAssembled } =
		isLarge && found?.length && shown
			? boughtIn(build, shown.design, found, placed!.every((index) => index >= 0) ? guide : undefined)
			: { bought: [], missing: [], isAssembled: false };
	const bodies = isLarge && found?.length && (found.length > 1 || bought.length) ? found : undefined;
	// The agent may save more than once on the way, so what is new is told from before the first of them.
	const versions = designs?.find(({ id }) => id === (live ? base?.id : saved?.design))?.versions;
	const isOwn = live || saved?.version === made?.version;
	const start = versions?.find(({ number }) => number === ((isOwn && first) || saved?.version));
	const before = versions?.find(({ number }) => number === (live && !first ? base?.version : start?.from));
	const since = bodies && before?.bodies?.length ? changesSince(bodies, before.bodies) : undefined;
	const groups = bodies && groupsOf(bodies.map(({ name }) => name));
	const parts = bodies && {
		triangles: bodies.map(({ triangles }) => triangles),
		colors: colorsOf(
			groups!,
			bodies.map(({ color }) => color),
		),
		bands: bodies.map(({ bands }) => bands),
		groups: [
			...groups!.map((group) => ({ ...group, change: group.bodies.map((i) => since?.changes[i]).find(Boolean) })),
			...bought.map(({ name, isUnsure, bodies: own }, n) => {
				const first = bodies.length + bought.slice(0, n).reduce((sum, { bodies }) => sum + bodies.length, 0);
				return { name, bodies: own.map((_, i) => first + i), bought: { isUnsure } };
			}),
		],
		...(bought.length && { bought: bought.flatMap(({ bodies }) => bodies) }),
		...(isAssembled && {
			files: placed!.map((index) => `api/instructions/${guide!.id}/${index}.stl`),
			standing: placed!.map((index) => ({ up: guide!.parts[index]!.up ?? [0, 0, 1], base: guide!.parts[index]!.base ?? 0 })),
		}),
	};
	const extra = (key: string, href: string, title: string, meta: string) =>
		h.a.key(key).class("chat-design-extra").attr("href", href).children(h.span(title), h.span.class("meta").children(meta), Icon(h, "next"));
	return h.section
		.class("chat-design")
		.attrs({ "aria-label": name, "data-live": live ? "" : undefined, "data-open": isLarge ? "" : undefined })
		.children(
			isLarge &&
				h.div.class("chat-design-stage").children(
					DesignView(h, {
						key: "view",
						props: {
							stl: model?.stl ?? (version ? version.stl : null),
							...(live && model && { steps: model.steps }),
							plates: model ? model.plates : version?.plates,
							paint: model ? model.paint : version?.paint,
							label: `${name} in 3D`,
							still: live ? `api/draft/${chat}/${live.revision}/preview.png` : still,
							...(look && { look }),
							...(parts && { parts }),
							inUse: !!look?.scene,
						},
					}),
					listed && on && VersionSteps(h, listed, on.number, { disabled: isBusy, onGo: (number) => onGo({ design: listed.id, to: number }) }),
				),
			isDeleted
				? h.div.class("job-link").children(DesignPicture(h, still), words)
				: h.a
						.class("job-link")
						.attr(
							"href",
							live
								? AppRoute.Draft.href({ params: { id: chat } })
								: AppRoute.Design.href({ params: { id: saved!.design }, search: { v: saved!.version, chat } }),
						)
						.children(isLarge ? Icon(h, "designs") : DesignPicture(h, still), words, Icon(h, "next")),
			!live && !isDeleted && NotMet(h, version?.verification),
			since &&
				since.gone.length > 0 &&
				h.p.class("chat-design-gone meta").children(
					`Gone since v${before!.number}: ${groupsOf(since.gone)
						.map(({ name }) => name)
						.join(", ")}`,
				),
			(bought.length > 0 || missing.length > 0) &&
				h.p
					.class("chat-design-bought meta")
					.children(
						bought.length > 0 && h.span.children(h.span.class("part-color").attrs({ "data-bought": "", "aria-hidden": "true" }), "Bought, not printed"),
						missing.length > 0 &&
							h.span.children(`Place not known yet: ${[...missing.slice(0, 4), ...(missing.length > 4 ? [`${missing.length - 4} more`] : [])].join(", ")}`),
					),
			look &&
				h.div
					.class("chat-design-scene")
					.children(
						h.p.class("meta").children(sceneFacts(look)),
						look.scene && Warnings(h, [...(look.scene.resized ? [resizedNote(look.scene.resized, "picture")] : []), ...look.scene.warnings]),
					),
			pictured &&
				extra(
					"in-use",
					AppRoute.Design.href({ params: { id: pictured.design }, search: { v: pictured.version, chat, view: "use" } }),
					"In use",
					look?.scene ? "Look around" : `v${pictured.version}`,
				),
			!isDeleted &&
				guides.map(({ id, design, version }) => {
					const steps = designs?.find((d) => d.id === design)?.instructions?.find((guide) => guide.id === id)?.steps.length;
					return extra(
						id,
						instructionsLink(design, id),
						"Assembly",
						[steps && `${steps} ${steps === 1 ? "step" : "steps"}`, version !== saved?.version && `v${version}`].filter(Boolean).join(" · "),
					);
				}),
			projects.map(({ id, name, assembly }) =>
				extra(
					`${id}-${assembly ? "checks" : "saved"}`,
					projectLink(id, assembly ? "assembly" : undefined, assembly?.pin),
					assembly ? "Fit check" : "Project",
					assembly ? checksOf(assembly) : name,
				),
			),
		);
};

export const checksOf = ({ version, review, unknown }: NonNullable<ProjectSave["assembly"]>) =>
	[`v${version}`, review && `${review} to review`, unknown && `${unknown} incomplete`, !review && !unknown && "Passed"].filter(Boolean).join(" · ");
