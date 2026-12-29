// A design in 3D with its dimensions, changed here and saved as a new version when the person says so.
import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { Design, Parameter, SavedVersion } from "../../src/api.ts";
import type { MeshReport, RemixPreview } from "../../src/remix-types.ts";
import { base64, cadFor, type Model, type ModelFile, MODEL_FILES, platesOf, readSource, versionFile } from "./cad.ts";
import { newId } from "./insecure.ts";
import { ModelView, Parameters, Problems } from "./model-view.ts";
import { type Origin, SaveDialog, ShareDialog } from "./save.ts";
import { readLink } from "./share.ts";
import { areasOf, splitPlates } from "../../src/plates.ts";
import { MAX_UPLOAD, shareOf } from "../../src/portable.ts";
import { isLocal } from "./store.ts";
import { AppRoute, post, type Setup, wire } from "./studio.ts";
import { type Crumb, PageHeader, Way } from "./trail.ts";
import { Blank, Icon, IconButton } from "./ui.ts";

const NO_CAD = "This page has no CAD engine, so it can't change or save designs.";

export type From = { design: Design; version: number } | "link" | { file: File };
type Expressions = Record<string, string>;
/** The versions of the dimensions made here, and which of them is shown. */
type Steps = { list: Expressions[]; at: number };
type Shown = Model & { url: string };
type Mesh = { stl: string; report: MeshReport };

const BenchMessage = UiSchema.TaggedEnum({
	Opened: { shown: wire<Shown>(), origin: wire<Origin>(), steps: Schema.NullOr(wire<Steps>()), mesh: Schema.NullOr(wire<Mesh>()) },
	FailedOpen: { reason: Schema.String },
	Changed: { change: wire<Expressions>() },
	Moved: { by: Schema.Number },
	Rebuilt: { shown: wire<Shown>() },
	FailedRebuild: { reason: Schema.String },
	Saved: { design: Schema.String, version: Schema.Number },
	Repair: {},
	FailedRepair: { reason: Schema.String },
});

const expressions = (parameters: readonly Parameter[]): Expressions => Object.fromEntries(parameters.map(({ name, expression }) => [name, expression]));
const difference = (from: Expressions, to: Expressions) => Object.fromEntries(Object.entries(to).filter(([name, value]) => from[name] !== value));
const show = (model: Model): Shown => ({ ...model, url: URL.createObjectURL(new Blob([model.stl])) });
const keyOf = (from: From) => (typeof from === "object" && "design" in from ? `bench/${from.design.id}/${from.version}` : undefined);

/** A broken STL opens, but it can't be saved as a solid. Only the studio counts its faults. */
async function inspect(from: From, setup: Setup): Promise<Mesh | null> {
	if (!setup.connected || typeof from !== "object" || !("file" in from) || !/\.stl$/i.test(from.file.name) || from.file.size > 8 * 1024 * 1024) return null;
	const stl = await base64(new Uint8Array(await from.file.arrayBuffer()));
	const report = await post<MeshReport>("remix/inspect", { stl }).catch(() => null);
	return report && (report.canRepair || !report.closed) ? { stl, report } : null;
}

async function open(from: From, setup: Setup): Promise<{ model: Model; origin: Origin }> {
	const cad = cadFor(setup);
	if (!cad) throw new Error(NO_CAD);
	if (from === "link") {
		const { name, kind, note, design, plates } = await readLink(location.hash);
		return { model: await cad.rebuild(design, {}), origin: { id: null, version: null, newest: null, name, kind, note, plates } };
	}
	if ("file" in from) {
		const { name } = from.file;
		if (!MODEL_FILES.some((extension) => name.toLowerCase().endsWith(extension))) throw new Error(`Open one of ${MODEL_FILES.join(", ")}`);
		if (/\.(json|sc)$/i.test(name) && from.file.size > MAX_UPLOAD) throw new Error("This design is larger than 64 MB.");
		const opened: ModelFile = { name, data: new Uint8Array(await from.file.arrayBuffer()) };
		const source = await readSource(opened);
		const title = name.replace(/(?:\.brozzle)?\.\w+$/, "");
		if (source === undefined)
			return {
				model: await cad.open(opened),
				origin: { id: null, version: null, newest: null, name: title, kind: "one-off", note: `From ${name}.`, plates: await platesOf(opened) },
			};
		const { design, ...share } = shareOf(source);
		const isShare = Object.hasOwn(source as object, "brozzle");
		return {
			model: await cad.rebuild(design, {}),
			origin: { id: null, version: null, newest: null, name: isShare ? share.name : title, kind: share.kind, note: share.note, plates: share.plates },
		};
	}
	const { id, name, kind, versions } = from.design;
	const version = versions.find(({ number }) => number === from.version)!;
	return {
		model: await cad.open(await versionFile(from.design, version.number)),
		origin: { id, version: version.number, newest: versions[0]!.number, name, kind, note: version.note, plates: version.plates },
	};
}

const Open = Command.make("Open", { args: { from: wire<From>(), setup: wire<Setup>() } }, ({ from, setup }) =>
	Effect.tryPromise({
		try: async () => {
			const [{ model, origin }, mesh] = await Promise.all([open(from, setup), inspect(from, setup)]);
			const key = keyOf(from);
			const kept = key ? (JSON.parse(sessionStorage.getItem(key) ?? "null") as Steps | null) : null;
			// Only the plates that its parts lie on.
			const plates = areasOf(splitPlates(model.stl, origin.plates ?? []));
			return { shown: show(model), origin: { ...origin, plates }, steps: kept, mesh };
		},
		catch: (error) => (error as Error).message,
	}).pipe(Effect.match({ onSuccess: (opened) => BenchMessage.Opened(opened), onFailure: (reason) => BenchMessage.FailedOpen({ reason }) })),
);

const Rebuild = Command.make("Rebuild", { args: { shown: wire<Shown>(), target: wire<Expressions>(), setup: wire<Setup>() } }, ({ shown, target, setup }) =>
	Effect.tryPromise({
		try: async () => {
			const next = show(await cadFor(setup)!.rebuild(shown.source, difference(expressions(shown.parameters), target)));
			// The view has read the old one long ago.
			setTimeout(() => URL.revokeObjectURL(shown.url), 10_000);
			return next;
		},
		catch: (error) => (error as Error).message,
	}).pipe(Effect.match({ onSuccess: (shown) => BenchMessage.Rebuilt({ shown }), onFailure: (reason) => BenchMessage.FailedRebuild({ reason }) })),
);

/** Looking at another tab must not cost the changes. */
const Keep = Command.make("Keep", { args: { key: Schema.UndefinedOr(Schema.String), steps: Schema.NullOr(wire<Steps>()) } }, ({ key, steps }) =>
	Effect.sync(() => {
		if (key && steps) sessionStorage.setItem(key, JSON.stringify(steps));
		else if (key) sessionStorage.removeItem(key);
	}),
);

/** The repair saves a new design, as a repair of a saved one does. */
const Repair = Command.make("Repair", { args: { stl: Schema.String, name: Schema.String } }, ({ stl, name }) =>
	Effect.tryPromise({
		try: async () => {
			const { hash } = await post<RemixPreview>("remix/preview", { stl, operation: "repair" });
			return post<SavedVersion>("remix/save", { stl, operation: "repair", hash, name: name.slice(0, 71) + " repaired", request: newId() });
		},
		catch: (error) => (error as Error).message,
	}).pipe(Effect.match({ onSuccess: (saved) => BenchMessage.Saved(saved), onFailure: (reason) => BenchMessage.FailedRepair({ reason }) })),
);

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const listed = (parts: (string | false)[]) =>
	parts
		.filter(Boolean)
		.join(", ")
		.replace(/, ([^,]*)$/, " and $1");

/** What is wrong with the mesh, in words. A repair can mend faces, but not fill a gap. */
const faults = ({ closed, duplicates, degenerate, flipped, openEdges, nonManifold }: MeshReport) =>
	closed
		? `This mesh has ${listed([duplicates > 0 && `${duplicates} duplicate`, degenerate > 0 && `${degenerate} zero-area`, flipped > 0 && `${flipped} inside-out`])} ${duplicates + degenerate + flipped === 1 ? "face" : "faces"}, so it may not save as a solid.`
		: openEdges || nonManifold
			? `This mesh isn't watertight: it has ${listed([openEdges > 0 && `gaps along ${count(openEdges, "edge")}`, nonManifold > 0 && `${count(nonManifold, "edge")} shared by more than two faces`])}. Close them in a mesh editor, then open it again.`
			: "This mesh has more than one shell, so it can't be repaired here.";

const BenchEvents = UiSchema.TaggedEnum({ Saved: { design: Schema.String, version: Schema.Number } });

export const Bench = Html.component({
	name: "Bench",
	props: Schema.Struct({ from: wire<From>(), setup: wire<Setup>(), back: Way, of: wire<readonly (typeof Crumb.Type)[]>() }),
	model: Schema.Struct({
		shown: Schema.NullOr(wire<Shown>()),
		origin: Schema.NullOr(wire<Origin>()),
		steps: wire<Steps>(),
		busy: Schema.Boolean,
		error: Schema.NullOr(Schema.String),
		mesh: Schema.NullOr(wire<Mesh>()),
		repairing: Schema.Boolean,
	}),
	message: BenchMessage,
	events: BenchEvents,
	restore: false,
}).make({
	init: ($) =>
		$.set({ shown: null, origin: null, steps: { list: [{}], at: 0 }, busy: true, error: null, mesh: null, repairing: false }).run(
			Open.make({ from: $.props.from, setup: $.props.setup }),
		),
	update: {
		Opened: ($, { shown, origin, steps: kept, mesh }) => {
			const steps = kept ?? { list: [expressions(shown.parameters)], at: 0 };
			const target = steps.list[steps.at]!;
			const isSame = Object.keys(difference(expressions(shown.parameters), target)).length === 0;
			const next = $.evolve({ shown, origin, steps, busy: !isSame, mesh });
			return isSame ? next : next.run(Rebuild.make({ shown, target, setup: $.props.setup }));
		},
		FailedOpen: ($, { reason }) => $.evolve({ busy: false, error: reason }),
		Changed: ($, { change }) => {
			const { steps, shown, busy } = $.model;
			const target = { ...steps.list[steps.at]!, ...change };
			const list = [...steps.list.slice(0, steps.at + 1), target];
			const next = $.evolve({ steps: { list, at: list.length - 1 }, busy: true, error: null });
			// One change at a time. The end of this one starts the next.
			return busy || !shown ? next : next.run(Rebuild.make({ shown, target, setup: $.props.setup }));
		},
		Moved: ($, { by }) => {
			const { steps, shown, busy } = $.model;
			const at = steps.at + by;
			const target = steps.list[at];
			if (!target || !shown) return $.model;
			const next = $.evolve({ steps: { ...steps, at }, busy: true, error: null });
			return busy ? next : next.run(Rebuild.make({ shown, target, setup: $.props.setup }));
		},
		Rebuilt: ($, { shown }) => {
			const { steps } = $.model;
			const target = steps.list[steps.at]!;
			const isSame = Object.keys(difference(expressions(shown.parameters), target)).length === 0;
			const next = $.evolve({ shown, busy: !isSame });
			return isSame
				? next.run(Keep.make({ key: keyOf($.props.from), steps: steps.list.length > 1 ? steps : null }).pipe(Command.asNoop))
				: next.run(Rebuild.make({ shown, target, setup: $.props.setup }));
		},
		// The shape on screen still stands, so the steps go back to it.
		FailedRebuild: ($, { reason }) => {
			const { shown, steps } = $.model;
			const now = shown ? expressions(shown.parameters) : {};
			const at = steps.list.findLastIndex((step, index) => index <= steps.at && Object.keys(difference(now, step)).length === 0);
			return $.evolve({ busy: false, error: reason, steps: { list: steps.list.slice(0, Math.max(at, 0) + 1), at: Math.max(at, 0) } });
		},
		Repair: ($) => {
			const { mesh, origin, repairing } = $.model;
			if (!mesh || !origin || repairing) return $.model;
			return $.evolve({ repairing: true, error: null }).run(Repair.make({ stl: mesh.stl, name: origin.name }));
		},
		FailedRepair: ($, { reason }) => $.evolve({ repairing: false, error: reason }),
		Saved: ($, saved) => $.run(Keep.make({ key: keyOf($.props.from), steps: null }).pipe(Command.asNoop)).emit(BenchEvents.Saved(saved)),
	},
	view: (h, { shown, origin, steps, busy, error, mesh, repairing }) => {
		const { from, setup } = h.props;
		const design = typeof from === "object" && "design" in from ? from : undefined;
		const current = async () => ({ source: shown!.source, stl: shown!.stl, ...(shown!.paint && { paint: shown!.paint }) });
		// From this browser to the studio.
		const canMove = setup.connected && origin?.id != null && isLocal(origin.id);
		return h.main.class("page bench").children(
			PageHeader(
				h,
				{
					back: h.props.back,
					of: h.props.of,
					// A file or a link isn't a design here until it is saved, so its page is named after it.
					...(design ? { title: "Adjust" } : { title: origin?.name ?? "Open a design", name: !!origin }),
				},
				[
					shown && origin && ShareDialog(h, { props: { origin, source: async () => shown.source } }),
					shown &&
						origin &&
						SaveDialog(h, {
							// A new design can be saved as it is. A version only once it differs.
							props: { origin, current, studio: setup.connected, disabled: busy || (origin.id !== null && steps.at === 0 && !canMove) },
							onEmit: { Saved: ({ saved }) => BenchMessage.Saved(saved) },
						}),
				],
			),
			!shown && error
				? Blank(h, "alert", "Can't open it", error)
				: h.div.class("bench-work").children(
						// An empty view while the design is built, so that the 3D view starts meanwhile.
						ModelView(
							h,
							{
								stl: shown?.url ?? "",
								view: design?.design.id ?? "new",
								label: origin?.name ?? "The model",
								busy,
								plates: origin?.plates,
								paint: shown?.paint,
							},
							[
								IconButton(h, { icon: "undo", label: "Undo", disabled: steps.at === 0, onPress: BenchMessage.Moved({ by: -1 }) }),
								IconButton(h, { icon: "redo", label: "Redo", disabled: steps.at === steps.list.length - 1, onPress: BenchMessage.Moved({ by: 1 }) }),
							],
						),
						h.div.class("bench-side").children(
							mesh &&
								h.div.class("problem", "mesh-faults").children(
									Icon(h, "alert"),
									h.p(faults(mesh.report)),
									mesh.report.canRepair &&
										h.button
											.class("text-button")
											.attrs({ type: "button", disabled: repairing ? "" : undefined })
											.on("click", BenchMessage.Repair())
											.children(repairing ? h.span.class("spinner") : Icon(h, "tool"), "Repair"),
								),
							error && h.p.class("problem").attr("role", "alert").children(error),
							shown && Problems(h, shown.problems),
							// The dimensions asked for, not the ones last built, so that quick taps add up.
							shown &&
								Parameters(
									h,
									shown.parameters.map((parameter) => ({ ...parameter, expression: steps.list[steps.at]![parameter.name] ?? parameter.expression })),
									{ disabled: false, onChange: (change) => BenchMessage.Changed({ change }) },
								),
							shown && shown.parameters.length === 0 && h.p("This design has no named dimensions."),
							origin?.id === null &&
								!!origin.plates?.length &&
								h.p(`It has ${origin.plates.length} plates: ${origin.plates.map(({ name }) => name).join(", ")}. Save it to print them one at a time.`),
							// A plain shape has no dimensions to change, but still scales as a whole, and a plate's holes still move.
							design &&
								shown?.parameters.length === 0 &&
								setup.connected &&
								h.a
									.class("text-button")
									.attr("href", AppRoute.Remix.href({ search: { design: design.design.id, v: design.version } }))
									.children(Icon(h, "adjust"), "Scale or move a hole"),
							design &&
								setup.engines.solidcraft &&
								h.a
									.class("button roomy")
									.attr("href", AppRoute.Editor.href({ params: { id: design.design.id }, search: { v: design.version } }))
									.children(Icon(h, "tool"), "Edit in SolidCraft"),
						),
					),
		);
	},
});
