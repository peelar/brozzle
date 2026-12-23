// The designs of a chat. Each request of the person has one card for a design, which every save and change of the agent updates.
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button } from "effect/ui/kit";
import type { ChatEntry, Design, Draft, GoRequest, PlateArea, Scene, Visual } from "../../src/api.ts";
import { subjectOf } from "../../src/design-name.ts";
import { ReloadPreview } from "./designs.ts";
import { instructionsLink } from "./instructions.ts";
import { liveModel, ModelView, PreviewFailure } from "./model-view.ts";
import { projectLink } from "./project-editor.ts";
import { sceneFacts, SceneView } from "./scene.ts";
import { AppRoute, type Result, wire } from "./studio.ts";
import { DesignPicture, Icon, IconButton, size, Warnings, resizedNote } from "./ui.ts";
import { VersionSteps, versionOf } from "./versions.ts";

type Saved = NonNullable<Result["saved"]>;
type Guide = Extract<Visual, { kind: "instructions" }>;
type ProjectSave = Extract<Visual, { kind: "project" }>;
type InUse = Extract<Visual, { kind: "scene" }>;

export type DesignCard = {
	/** The same from the first shape to the last save, so that the 3D view and its camera stay. */
	key: string;
	saved?: Saved;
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

const CHANGING = new Set(["new_design", "open_design", "call_command", "batch"]);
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

/** `live` is the open design while the agent changes it. */
export function designCards(entries: readonly ChatEntry[], live: Draft | null): DesignCards {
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
	/** The agent gave parts colors, which the card doesn't show either. */
	let isColored = false;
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
				isColored = !/^(new|open)_design$/.test(part.name) && (isColored || /"appearance\./.test(args));
				begun ??= index;
				changed = index;
			}
			isAnswered = !entry.parts.some(({ type }) => type === "call");
		} else if (entry.type === "result") {
			const call = calls.get(entry.callId);
			if (call?.name === "screenshot") {
				const { view = "iso", camera, labels } = (call.args ?? {}) as Record<string, unknown>;
				if (!entry.isError && !isCut && !isColored && !camera && !labels && (view === "iso" || view === "home")) shots.set(entry.id, changes);
			}
			const at = call?.index ?? index;
			const saved = savedBy(call?.name, entry);
			if (saved) {
				newest = works.find((work) => work.saved?.design === saved.design) ?? add(begun ?? at);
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
				if (shots.has(shot!) && works.some((work) => work.changes === shots.get(shot!))) take(index, url!);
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
});

/** The design in 3D, or its picture and a way to try again. With a `scene` it also shows in use. */
const DesignView = Html.component({
	name: "DesignView",
	props: Schema.Struct({
		stl: Schema.NullOr(Schema.String),
		steps: Schema.optional(Schema.Array(Schema.String)),
		plates: Schema.optional(wire<readonly PlateArea[]>()),
		label: Schema.String,
		still: Schema.NullOr(Schema.String),
		scene: Schema.optional(wire<Scene>()),
		/** Starts with the scene, because the request asked for it. */
		inUse: Schema.Boolean,
	}),
	model: Schema.Struct({
		failure: Schema.NullOr(PreviewFailure),
		fresh: Schema.NullOr(Schema.String),
		reloading: Schema.Boolean,
		/** What the person switched to. */
		inUse: Schema.NullOr(Schema.Boolean),
	}),
	message: ViewMessage,
	restore: false,
}).make({
	init: () => ({ failure: null, fresh: null, reloading: false, inUse: null }),
	update: {
		Failed: ($, { failure }) => $.evolve({ failure }),
		Switched: ($, { inUse }) => $.evolve({ inUse }),
		Retried: ($, { stl }) =>
			$.model.failure?.reason === "viewer" ? $.evolve({ reloading: true }).run(ReloadPreview.make()) : $.evolve({ failure: null, fresh: stl }),
	},
	view: (h, { failure, fresh, reloading, inUse: chosen }) => {
		const { stl, steps, plates, label, still, scene } = h.props;
		const inUse = !!scene && (chosen ?? h.props.inUse);
		const isShown = stl === null || !failure || (failure.stl !== null && failure.stl !== stl);
		return h.div.attr("data-scene", scene ? "" : undefined).children(
			inUse
				? SceneView(h, scene, { label: label.replace(/in 3D$/, "in use"), still: true })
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
			scene &&
				IconButton(h, {
					icon: inUse ? "designs" : "photo",
					label: inUse ? "Show in 3D" : "Show in use",
					onPress: ViewMessage.Switched({ inUse: !inUse }),
				}).class("stage-markup"),
		);
	},
});

/** `openDesign` is what the chat has open, and `designs` is null until they are loaded. */
export const designCard = <M>(
	h: Html.H<M>,
	{ saved: made, picture, isLive, isOpen, guides, projects, inUse }: DesignCard,
	{
		chat,
		openDesign,
		isBusy,
		designs,
		onGo,
	}: { chat: string; openDesign: Draft | null; isBusy: boolean; designs: readonly Design[] | null; onGo: (request: GoRequest) => M },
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
	const scene = isLarge && !live ? scenes.find((scene) => scene.version === saved?.version) : undefined;
	const pictured = scene ?? scenes.find(({ id }) => id === inUse?.id);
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
							label: `${name} in 3D`,
							still: live ? `api/draft/${chat}/${live.revision}/preview.png` : still,
							...(scene && { scene }),
							inUse: !!inUse,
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
			scene &&
				h.div
					.class("chat-design-scene")
					.children(
						h.p.class("meta").children(sceneFacts(scene)),
						Warnings(h, [...(scene.resized ? [resizedNote(scene.resized, "picture")] : []), ...scene.warnings]),
					),
			pictured &&
				extra(
					"in-use",
					AppRoute.Design.href({ params: { id: pictured.design }, search: { v: pictured.version, chat, view: "use" } }),
					"In use",
					scene ? "Look around" : `Illustration of v${pictured.version}`,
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
