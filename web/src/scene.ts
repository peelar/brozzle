// A saved version in use, as an illustration: in the chat a still, on the design's page one to look around in.
import { Effect, Schema } from "effect";
import { Component, Mount } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { Scene } from "../../src/api.ts";
import { wire } from "./studio.ts";
import { Icon } from "./ui.ts";

/** The stills drawn so far, by scene. A scene never changes, so coming back to a chat draws nothing again. */
const stills = new Map<string, ImageBitmap>();
const STILL = { width: 1120, height: 840 };

const ShowScene = Mount.make("ShowScene", { args: { scene: wire<Scene>(), still: Schema.Boolean } }, (canvas: HTMLCanvasElement, { scene, still }) =>
	Effect.gen(function* () {
		const drawn = still && stills.get(scene.id);
		if (drawn) {
			[canvas.width, canvas.height] = [drawn.width, drawn.height];
			canvas.getContext("2d")!.drawImage(drawn, 0, 0);
			canvas.dataset.done = "";
			return yield* Effect.never;
		}
		const [{ createSceneViewer }, stls] = yield* Effect.tryPromise((signal) =>
			Promise.all([
				import("./scene-viewer.ts"),
				Promise.all(
					scene.printed.map(async (_, i) => {
						const response = await fetch(`/api/scenes/${scene.id}/${i}.stl`, { signal });
						if (!response.ok) throw new Error();
						return new Uint8Array(await response.arrayBuffer());
					}),
				),
				// The labels on bought parts are drawn once, so their font has to be there.
				document.fonts.load("600 100px Archivo"),
			]),
		);
		if (!still) {
			yield* Effect.acquireRelease(
				Effect.try(() => createSceneViewer(canvas, scene, stls)),
				(viewer) => Effect.sync(() => viewer.close()),
			);
			return yield* Effect.never;
		}
		// A browser keeps only a few 3D views open at once, so a chat keeps the finished picture instead of one.
		yield* Effect.scoped(
			Effect.gen(function* () {
				const viewer = yield* Effect.acquireRelease(
					Effect.try(() => createSceneViewer(canvas, scene, stls, STILL)),
					(viewer) => Effect.sync(() => viewer.close()),
				);
				yield* Effect.promise(() => viewer.done);
				stills.set(scene.id, yield* Effect.promise(() => createImageBitmap(canvas)));
			}),
		);
		return yield* Effect.never;
	}).pipe(
		Effect.scoped,
		Effect.catch(() => Effect.sync(() => void (canvas.dataset.failed = ""))),
		Effect.as(Component.noop),
	),
);

export const SceneView = <M>(h: Html.H<M>, scene: Scene, { label, still }: { label: string; still: boolean }) =>
	h.div
		.key(scene.id)
		.class("model-view scene-view")
		.attr("data-still", still ? "" : undefined)
		.children(
			h.canvas.attrs({ role: "img", "aria-label": label, tabindex: still ? undefined : "0" }).onMount(ShowScene({ scene, still })),
			h.p.class("model-view-failed").children("This browser can’t show 3D."),
			h.span.class("sticker").children("Illustration"),
		);

/** The everyday objects at their real size. `scene-viewer.ts` draws them. */
const BESIDE = { pencil: "The pencil is 175 mm long.", mug: "The mug is 95 mm tall.", switch: "The light switch is 80 mm wide." };

/** What in it is the design, and what isn't. */
export const sceneFacts = ({ version, bought, beside }: Scene) => {
	const added = bought.map(({ name, at }) => (at.length > 1 ? `${at.length} × ${name}` : name)).join(", ");
	return [`The print has v${version}’s real shape.`, added && `Not printed: ${added}.`, BESIDE[beside], "Colors and light are approximate."]
		.filter(Boolean)
		.join(" ");
};

export const SceneWarnings = <M>(h: Html.H<M>, { warnings }: Scene) =>
	warnings.length > 0 &&
	h.p
		.class("warning")
		.children(Icon(h, "alert"), h.span(warnings.length > 3 ? [...warnings.slice(0, 3), `And ${warnings.length - 3} more.`].join(" ") : warnings.join(" ")));
