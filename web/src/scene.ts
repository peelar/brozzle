// A saved version like a photo: in the chat a still, on the design's page one to look around in. Every version has one, of
// the print as it is saved. A scene the agent made shows it in use instead, with what is bought for it.
import { Effect, Schema } from "effect";
import { Component, Mount } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { Band, Design, DesignVersion, Paint, Plate, PlateArea, Scene } from "../../src/api.ts";
import { besideOf } from "../../src/beside.ts";
import { areasOf, together } from "../../src/plates.ts";
import { stlCorners } from "../../src/project.ts";
import { wire } from "./studio.ts";

/** For a filament nobody chose: a gray, and not a color somebody might take for theirs. */
const GRAY = "#b6b2a9";

/** A printed mesh and where it is loaded from. Its colors are of all of it by height, or of runs of its triangles. */
type Printed = { stl: string; color?: string; layers: readonly [number, number, number]; bands?: Band[]; base?: number; paint?: readonly Paint[] };

/** How a saved version looks in its picture. */
export type Look = Pick<Scene, "version" | "setting" | "beside" | "stands" | "bought"> & {
	/** The same for the same shapes in the same colors, so that one is drawn once. */
	key: string;
	printed: Printed[];
	/** Those of a version with several, whose mesh has them far apart. */
	plates?: PlateArea[];
	/** The scene of the agent's that it shows. */
	scene?: Scene;
};

/**
 * The scene the agent made of a version, or else the version as it is saved, on a table: put together when it has
 * instructions, and only the `plate` that shows.
 */
export function lookOf(design: Pick<Design, "scenes" | "instructions">, version: DesignVersion, plate?: Plate): Look {
	const scene = plate ? undefined : design.scenes?.find((scene) => scene.version === version.number);
	if (scene) {
		const { id, setting, beside, stands, bought, printed } = scene;
		const files = printed.map(({ color, layers, bands, base }, i) => ({ stl: `/api/scenes/${id}/${i}.stl`, color, layers, ...(bands && { bands, base }) }));
		return { version: version.number, setting, beside, stands, bought, key: id, printed: files, scene };
	}
	const guide = plate ? undefined : design.instructions?.find((guide) => guide.version === version.number);
	const placed = version.bodies?.map(({ name }) => guide?.parts.findIndex((part) => part.need === undefined && part.name === name) ?? -1);
	const printed: Printed[] =
		guide && placed?.length && placed.every((index) => index >= 0)
			? version.bodies!.map(({ color, bands }, i) => {
					const { up = [0, 0, 1], base = 0 } = guide.parts[placed[i]!]!;
					return { stl: `api/instructions/${guide.id}/${placed[i]}.stl`, ...(color && { color }), layers: up, ...(bands && { bands, base }) };
				})
			: [{ stl: (plate ?? version).stl, layers: [0, 0, 1], ...((plate ?? version).paint && { paint: (plate ?? version).paint! }) }];
	const plates = plate || printed.length > 1 ? undefined : version.plates;
	// Each plate is a print of its own, so the largest of them says what to put beside them.
	const sizes = plate ? [plate.size] : (plates?.map(({ size }) => size) ?? [version.size]);
	return {
		version: version.number,
		setting: "table",
		beside: besideOf(Math.max(...sizes.flat())),
		stands: [0, 0, 0],
		bought: [],
		key: JSON.stringify(printed),
		printed,
		...(plates && { plates: areasOf(plates) }),
	};
}

/** The stills drawn last, by their height and look. Coming back to a chat then draws nothing again. */
const stills = new Map<string, ImageBitmap>();
/** How wide a still is drawn. */
const STILL = 1120;
const KEPT = 8;

const ShowScene = Mount.make("ShowScene", { args: { look: wire<Look>(), still: Schema.Boolean } }, (canvas: HTMLCanvasElement, { look, still }) =>
	Effect.gen(function* () {
		// A still is as tall as the room the model has, so that switching between them moves nothing.
		const size = { width: STILL, height: Math.min(Math.max(Math.round((STILL * canvas.clientHeight) / canvas.clientWidth) || 840, 420), 1680) };
		const kept = `${size.height} ${look.key}`;
		const drawn = still && stills.get(kept);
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
					look.printed.map(async ({ stl }) => {
						const response = await fetch(stl, { signal });
						if (!response.ok) throw new Error();
						return new Uint8Array(await response.arrayBuffer());
					}),
				),
				// The labels on bought parts are drawn once, so their font has to be there.
				document.fonts.load("600 100px Archivo"),
			]),
		);
		const areas = look.plates?.map(({ area }) => area) ?? [];
		const shapes = look.printed.map(({ color = GRAY, layers, bands, base = 0, paint }, i) => {
			const corners = stlCorners(together(stls[i]!, areas).stl);
			return { corners, color, layers, paint: paint ?? (bands && [{ triangles: corners.length / 9, bands, up: [...layers], base }]) };
		});
		if (!still) {
			yield* Effect.acquireRelease(
				Effect.try(() => createSceneViewer(canvas, look, shapes)),
				(viewer) => Effect.sync(() => viewer.close()),
			);
			return yield* Effect.never;
		}
		// A browser keeps only a few 3D views open at once, so a chat keeps the finished picture instead of one.
		yield* Effect.scoped(
			Effect.gen(function* () {
				const viewer = yield* Effect.acquireRelease(
					Effect.try(() => createSceneViewer(canvas, look, shapes, size)),
					(viewer) => Effect.sync(() => viewer.close()),
				);
				yield* Effect.promise(() => viewer.done);
				stills.set(kept, yield* Effect.promise(() => createImageBitmap(canvas)));
				for (const [key, old] of [...stills].slice(0, -KEPT)) {
					old.close();
					stills.delete(key);
				}
			}),
		);
		return yield* Effect.never;
	}).pipe(
		Effect.scoped,
		// It ends only when it couldn't be drawn.
		Effect.catch(() => Effect.sync(() => void (canvas.dataset.failed = ""))),
	),
);

/** `onFailed` is sent when it can't be drawn, as where the browser has no WebGL. */
export const SceneView = <M>(h: Html.H<M>, look: Look, { label, still, onFailed }: { label: string; still: boolean; onFailed?: M }) =>
	h.div
		.key(look.key)
		.class("model-view scene-view")
		.attr("data-still", still ? "" : undefined)
		.children(
			h.canvas
				.attrs({ role: "img", "aria-label": label, tabindex: still ? undefined : "0" })
				.onMount(ShowScene({ look, still }).pipe(Mount.map(() => onFailed ?? Component.noop))),
			h.p.class("model-view-failed").children("This browser can’t show 3D."),
		);

/** Where the print is in it, for a label. Only a scene of the agent's has it in use. */
export const whereIn = ({ scene }: Look) => (scene ? "in use" : "on a table");

/** The everyday objects at their real size. `scene-viewer.ts` draws them. */
const BESIDE = {
	battery: "The AA battery is 50 mm long.",
	pencil: "The pencil is 175 mm long.",
	mug: "The mug is 95 mm tall.",
	switch: "The light switch is 80 mm wide.",
};

/** What in it is the design, and what isn't. */
export const sceneFacts = ({ version, bought, beside, printed, scene }: Look) => {
	const added = bought.map(({ name, at }) => (at.length > 1 ? `${at.length} × ${name}` : name)).join(", ");
	const isGray = printed.some(({ color, bands, paint }) => (paint ? paint.some((run) => !run.color && !run.bands) : !color && !bands));
	return [
		scene && `The print has v${version}’s real shape.`,
		added && `Not printed: ${added}.`,
		BESIDE[beside],
		isGray ? "Gray means no color was chosen." : "Colors and light are approximate.",
	]
		.filter(Boolean)
		.join(" ");
};
