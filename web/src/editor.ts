// SolidCraft itself, in a frame. It keeps nothing: the design goes in when it opens and comes out on saving.
import { Effect, Schema } from "effect";
import { Command, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { Design } from "../../src/api.ts";
import { type DesignSource, portable } from "../../src/portable.ts";
import { type Cad, cadFor, readVersion } from "./cad.ts";
import { type Origin, SaveDialog } from "./save.ts";
import { AppRoute, type Setup, wire } from "./studio.ts";
import { Blank, IconLink } from "./ui.ts";

type SolidCraft = { request<T = unknown>(method: string, params?: object): Promise<T> };
type Exported = { text: string; revision: number; dirty: boolean };

const EditorMessage = UiSchema.TaggedEnum({ Ready: {}, Failed: { reason: Schema.String }, Saved: { design: Schema.String, version: Schema.Number } });
const EditorEvents = UiSchema.TaggedEnum({ Saved: { design: Schema.String, version: Schema.Number } });

/** The design in the frame now. There is one at a time. */
let exportDesign: (() => Promise<Exported>) | undefined;
const keyOf = (id: string, version: number) => `editor/${document.documentElement.dataset.workspace ?? "local"}/${id}/${version}`;

async function waitFor(frame: HTMLIFrameElement, signal: AbortSignal): Promise<SolidCraft> {
	for (const end = Date.now() + 120_000; Date.now() < end;) {
		const app = (frame.contentWindow as (Window & { solidcraft?: SolidCraft }) | null)?.solidcraft;
		if (app) return app;
		await new Promise((resolve) => setTimeout(resolve, 100));
		signal.throwIfAborted();
	}
	throw new Error("SolidCraft didn't start in this browser.");
}

const OpenEditor = Mount.make(
	"OpenEditor",
	{ args: { design: wire<Design>(), version: Schema.Number, entry: Schema.String } },
	(frame: HTMLIFrameElement, { design, version, entry }) =>
		Effect.gen(function* () {
			const key = keyOf(design.id, version);
			yield* Effect.tryPromise({
				try: async (signal) => {
					const source = sessionStorage.getItem(key) ?? JSON.stringify(portable(await readVersion(design, version)));
					frame.src = new URL(`/engines/solidcraft/${entry}?embed=editor`, location.href).href;
					const app = await waitFor(frame, signal);
					await app.request("ui.home", { open: false });
					await app.request("document.import", { text: source, name: design.name });
					exportDesign = () => app.request<Exported>("document.export");
				},
				catch: (error) => error as Error,
			});
			const opened = yield* Effect.promise(() => exportDesign!());
			// Looking at another tab closes the frame, so its design is kept here as it changes.
			const keep = Effect.tryPromise(async () => {
				const { text, revision } = await exportDesign!();
				if (revision !== opened.revision) sessionStorage.setItem(key, text);
			}).pipe(Effect.ignore);
			yield* Effect.forkScoped(Effect.forever(Effect.sleep("2 seconds").pipe(Effect.andThen(keep))));
			yield* Effect.addFinalizer(() => Effect.sync(() => void (exportDesign = undefined)));
			return EditorMessage.Ready();
		}).pipe(Effect.catch((error) => Effect.succeed(EditorMessage.Failed({ reason: error.message })))),
);

const Forget = Command.make("Forget", { args: { key: Schema.String } }, ({ key }) => Effect.sync(() => sessionStorage.removeItem(key)));

/** Built once more without the window, which gives the shape to keep with the design. */
const current = (cad: Cad) => async () => {
	if (!exportDesign) throw new Error("SolidCraft isn't ready yet.");
	const { source, stl, problems } = await cad.rebuild(portable(JSON.parse((await exportDesign()).text)) as DesignSource, {});
	if (problems.length) throw new Error(problems.join(" "));
	return { source, stl };
};

export const Editor = Html.component({
	name: "Editor",
	props: Schema.Struct({ design: wire<Design>(), version: Schema.Number, setup: wire<Setup>() }),
	model: Schema.Struct({ ready: Schema.Boolean, error: Schema.NullOr(Schema.String) }),
	message: EditorMessage,
	events: EditorEvents,
	restore: false,
}).make({
	init: () => ({ ready: false, error: null }),
	update: {
		Ready: ($) => $.evolve({ ready: true }),
		Failed: ($, { reason }) => $.evolve({ error: reason }),
		Saved: ($, saved) => $.run(Forget.make({ key: keyOf($.props.design.id, $.props.version) }).pipe(Command.asNoop)).emit(EditorEvents.Saved(saved)),
	},
	view: (h, { ready, error }) => {
		const { design, version, setup } = h.props;
		const back = AppRoute.Design.href({ params: { id: design.id }, search: { v: version } });
		const cad = cadFor(setup);
		const engine = setup.engines.solidcraft;
		const origin: Origin = { id: design.id, version, name: design.name, kind: design.kind, note: "" };
		const problem = engine && cad ? error : "SolidCraft isn't installed here.";
		return h.main.class("page editor").children(
			h.header.class("bar").children(
				IconLink(h, { icon: "back", label: "Back", href: back }),
				h.h1.class("tag").children(design.name),
				h.span.class("sticker").children(`v${version}`),
				h.span.class("gap"),
				cad &&
					!problem &&
					SaveDialog(h, {
						props: { origin, current: current(cad), studio: setup.connected, disabled: !ready },
						onEmit: { Saved: ({ saved }) => EditorMessage.Saved(saved) },
					}),
			),
			problem
				? Blank(h, "Can't open it", problem, [h.a.class("button").attr("href", back).children("Back")])
				: h.div
						.class("editor-frame")
						.attr("aria-busy", ready ? undefined : "true")
						.children(
							h.iframe.attrs({ title: "SolidCraft" }).onMount(OpenEditor({ design, version, entry: engine!.entry })),
							!ready && h.p.class("working").attr("role", "status").children(h.span.class("spinner"), "Starting SolidCraft"),
						),
		);
	},
});
