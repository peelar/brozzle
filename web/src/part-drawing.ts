// A bought part from above with its real proportions, holes and ports, for measuring it.
import type { Html } from "effect/ui/html";
import type { Reference, SizeSource } from "../../src/api.ts";
import { sizesOf } from "../../src/part-sizes.ts";

const mm = (n: number) => String(Number(n.toFixed(2)));
export const outerSize = ({ width, depth, height }: Reference) => `${[width, depth, height].map(mm).join(" × ")} mm`;

/** How much of a part the person measured himself. Empty until he did. */
export const measured = (reference: Reference) => {
	const sizes = sizesOf(reference);
	const mine = sizes.filter(({ by }) => by === "you").length;
	return mine ? `${mine} of ${sizes.length} measured` : "";
};

/** Who a size comes from, in the person's words. */
export const vouchedBy = (by: SizeSource | undefined) => (by ? { you: "You measured", photo: "From your photo", maker: "From the maker" }[by] : "Assumed");

export const PartDrawing = <M>(h: Html.H<M>, reference: Reference, name: string) => {
	const { width, depth, holes, below, ports = [] } = reference;
	// Drawn in units of a hundredth of its longer side, so that lines and letters come out alike for a chip and a display.
	const unit = 100 / Math.max(width, depth);
	const [w, d] = [width * unit, depth * unit];
	const measured = new Set(sizesOf(reference).flatMap(({ name, by }) => (by === "you" ? [name] : [])));
	const round = (n: number) => n.toFixed(2);
	const box = (x: number, y: number, across: number, along: number) => ({ x: round(x), y: round(d - y - along), width: round(across), height: round(along) });
	const label = (key: string, value: number, x: number, y: number) =>
		h.svgText
			.key(key)
			.attrs({ x: round(x), y: round(y), "text-anchor": "middle", "data-measured": measured.has(key) ? "" : undefined })
			.children(mm(value));
	const rim = 3;
	const marks = ports.map((port) => {
		const [across, along, half, out] = [port.across * unit, port.up * unit, (port.width * unit) / 2, port.out * unit];
		const at =
			port.face === "left"
				? box(-out, across - half, out + rim, 2 * half)
				: port.face === "right"
					? box(w - rim, across - half, out + rim, 2 * half)
					: port.face === "front"
						? box(across - half, -out, 2 * half, out + rim)
						: port.face === "back"
							? box(across - half, d - rim, 2 * half, out + rim)
							: box(across - half, along - (port.height * unit) / 2, 2 * half, port.height * unit);
		return h.rect
			.key(port.name)
			.class("part-port")
			.attrs({ ...at, rx: "1", "data-below": port.face === "bottom" ? "" : undefined });
	});
	const out = Math.max(0, ...ports.map((port) => port.out * unit));
	const [left, bottom] = [-9 - out, d + 9 + out];
	return h.svg
		.class("part-drawing")
		.attrs({
			viewBox: [left - 14, -5 - out, w - left + 19 + out, bottom + 18 + out].map(round).join(" "),
			role: "img",
			"aria-label": `${name} from above, ${outerSize(reference)}`,
		})
		.children(
			h.rect.class("part-outline").attrs({ x: "0", y: "0", width: round(w), height: round(d), rx: "2" }),
			below &&
				h.rect
					.class("part-below")
					.attrs({ ...box(((width - below.width) / 2) * unit, ((depth - below.depth) / 2) * unit, below.width * unit, below.depth * unit), rx: "1" }),
			holes.map((hole, i) =>
				h.circle
					.key(String(i))
					.class("part-hole")
					.attrs({ cx: round(hole.x * unit), cy: round(d - hole.y * unit), r: round((hole.diameter * unit) / 2) }),
			),
			marks,
			h.path.class("part-measure").attr("d", `M0 ${round(bottom - 2)}v4M${round(w)} ${round(bottom - 2)}v4M0 ${round(bottom)}H${round(w)}`),
			h.path.class("part-measure").attr("d", `M${round(left - 2)} 0h4M${round(left - 2)} ${round(d)}h4M${round(left)} 0V${round(d)}`),
			label("Width", width, w / 2, bottom + 9),
			h.g.attr("transform", `rotate(-90 ${round(left - 4)} ${round(d / 2)})`).children(label("Depth", depth, left - 4, d / 2)),
		);
};
