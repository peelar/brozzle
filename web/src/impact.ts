import { Effect, Schema } from "effect";
import { Command, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { Design, DesignVersion } from "../../src/api.ts";
import { cadWords } from "../../src/design-name.ts";
import { backFrom } from "../../src/history.ts";
import { changedParts, impact, partsStl } from "../../src/impact.ts";
import { PROFILES, type SliceSettings } from "../../src/project.ts";
import { MAX_UPLOAD } from "../../src/portable.ts";
import { cadFor } from "./cad.ts";
import { Compare } from "./compare.ts";
import { SaveDialog, SaveEvents } from "./save.ts";
import { type Setup, wire } from "./studio.ts";
import { Icon } from "./ui.ts";

const Actions = UiSchema.TaggedEnum({
	Opened: { from: Schema.Number, parts: Schema.Array(Schema.String) },
	Loaded: { file: Schema.instanceOf(File) },
	Failed: { reason: Schema.String },
	Saved: { design: Schema.String, version: Schema.Number },
});

const Download = Mount.make("DownloadParts", { args: { file: Schema.instanceOf(File) } }, (link: HTMLAnchorElement, { file }) =>
	Effect.acquireRelease(
		Effect.sync(() => (link.href = URL.createObjectURL(file))),
		(url) => Effect.sync(() => URL.revokeObjectURL(url)),
	).pipe(Effect.andThen(Effect.never)),
);

const Extract = Command.make(
	"ExtractParts",
	{ args: { name: Schema.String, version: wire<DesignVersion>(), parts: Schema.Array(Schema.String) } },
	({ name, version, parts }) =>
		Effect.tryPromise({
			try: async (signal) => {
				const response = await fetch(version.stl, { signal });
				if (!response.ok) throw new Error("Couldn’t load the model.");
				const data = partsStl(new Uint8Array(await response.arrayBuffer()), version.bodies!, parts);
				return Actions.Loaded({ file: new File([data], name, { type: "model/stl" }) });
			},
			catch: (error) => (error as Error).message,
		}).pipe(Effect.catch((reason) => Effect.succeed(Actions.Failed({ reason })))),
);

const label = (names: readonly string[]) => names.map(cadWords).join(", ");
const change = (name: string) => cadWords(name).replace(/^[a-z]/, (letter) => letter.toUpperCase());

/** Check what changed since the edit's parent and, separately, what the person has already printed. */
export const Impact = Html.component({
	name: "VersionChanges",
	props: Schema.Struct({
		design: wire<Design>(),
		version: wire<DesignVersion>(),
		printed: Schema.UndefinedOr(Schema.Number),
		setup: Schema.UndefinedOr(wire<Setup>()),
		settings: wire<SliceSettings>(),
	}),
	model: Schema.Struct({ busy: Schema.Boolean, file: Schema.NullOr(Schema.instanceOf(File)), error: Schema.String }),
	message: Actions,
	events: SaveEvents,
	restore: false,
}).make({
	init: () => ({ busy: false, file: null, error: "" }),
	update: {
		Opened: ($, { from, parts }) => {
			if (!parts.length || $.model.file || $.model.busy) return $.model;
			const { design, version } = $.props;
			return $.evolve({ busy: true, error: "" }).run(Extract.make({ name: `${design.id}-v${version.number}-changes-since-v${from}.stl`, version, parts }));
		},
		Loaded: ($, { file }) => $.evolve({ file, busy: false }),
		Failed: ($, { reason }) => $.evolve({ error: reason, busy: false }),
		Saved: ($, { design, version }) => $.emit(SaveEvents.Saved({ saved: { design, version } })),
	},
	view: (h, { busy, file, error }) => {
		const { design, version, printed, setup, settings } = h.props;
		const parent = backFrom(design, version.number);
		const before = design.versions.find((other) => other.number === parent);
		if (!before) return h.div.class("hidden");
		const diff = impact(before, version);
		const previous = design.versions.find((other) => other.number === printed);
		const reprint = previous && previous !== before ? impact(previous, version) : diff;
		const pieces = changedParts(version, reprint);
		const canEstimate = !version.plates?.length && !before.plates?.length && PROFILES[settings.profile]?.filaments[settings.filament] && setup?.engines.slicer;
		const count = diff.bodies && diff.bodies.added.length + diff.bodies.changed.length + diff.bodies.removed.length;
		const cad = setup && cadFor(setup);
		const report = ({ bodies }: ReturnType<typeof impact>) =>
			bodies && [
				bodies.added.length > 0 && h.p.children("New", h.strong(label(bodies.added))),
				bodies.changed.length > 0 && h.p.children("Changed", h.strong(label(bodies.changed))),
				bodies.removed.length > 0 && h.p.children("Removed", h.strong(label(bodies.removed))),
				bodies.unchanged.length > 0 && h.p.children("Unchanged", h.strong(label(bodies.unchanged))),
			];
		if (!diff.bodies && !diff.changes_mm.length && !canEstimate) return h.div.class("hidden");
		return h.details.class("revision-impact").children(
			h.summary
				.on("click", Actions.Opened({ from: reprint.from, parts: pieces ?? [] }))
				.children(
					h.span(`Changes since v${before.number}`),
					count !== undefined && h.span.class("meta").children(count === 0 ? "Same parts" : `${count} ${count === 1 ? "part" : "parts"} changed`),
				),
			h.div.class("estimate-pair").children(
				diff.changes_mm.map(({ name, before, after }) => h.p.children(change(name), h.strong(`${before} → ${after} mm`))),
				report(diff),
			),
			canEstimate &&
				Compare(h, {
					key: JSON.stringify(settings),
					props: { before: before.stl, after: version.stl, versions: { before: before.number, after: version.number }, engine: canEstimate, settings },
				}),
			previous &&
				reprint !== diff &&
				reprint.bodies &&
				h.div.class("estimate-pair").children(h.strong(`Since you printed v${previous.number}`), report(reprint)),
			pieces &&
				h.div.class("changed-parts").children(
					h.p.children(
						h.strong(previous ? `You printed v${reprint.from}.` : `Already printed v${reprint.from}?`),
						" Reuse the unchanged parts if they still fit.",
					),
					busy && h.p.attr("role", "status").children("Separating parts…"),
					error && h.p.class("note-error").attr("role", "alert").children(error),
					file && [
						h.a
							.class("text-button")
							.attr("download", file.name)
							.onMount(Download({ file }))
							.children(Icon(h, "download"), pieces.length === 1 ? `${label(pieces)} only · STL` : "Changed parts · STL"),
						cad &&
							!version.credit &&
							file.size <= MAX_UPLOAD &&
							SaveDialog(h, {
								props: {
									asCopy: true,
									disabled: false,
									studio: setup!.connected,
									origin: {
										id: null,
										version: null,
										newest: null,
										name: `${design.name} v${version.number} · ${label(pieces)}`.slice(0, 80),
										kind: "one-off",
										note: `Parts changed between v${reprint.from} and v${version.number}.`,
									},
									current: async () => cad.open({ name: file.name, data: new Uint8Array(await file.arrayBuffer()) }),
								},
								onEmit: { Saved: ({ saved }) => Actions.Saved(saved) },
							}),
					],
				),
		);
	},
});
