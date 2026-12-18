import type { Html } from "effect/ui/html";

// Project a stack of hollow cross sections onto an isometric build plate.
function slices() {
	return Array.from({ length: 42 }, (_, layer) => {
		const t = layer / 41;
		const outline = Array.from({ length: 120 }, (_, i) => {
			const angle = (i * Math.PI) / 60;
			const twist = angle + t * 1.15;
			const radius = 87 + 16 * Math.cos(8 * twist);
			return [radius * Math.cos(angle), radius * Math.sin(angle) * 0.48].map((n) => n.toFixed(1)).join(",");
		});
		return { d: "M" + outline.join("L") + "Z M-42 0a42 20 0 1 0 84 0a42 20 0 1 0-84 0Z", y: 180 - layer * 2.7 };
	});
}

export const Specimen = <M>(h: Html.H<M>) =>
	h.svg
		.class("specimen")
		.attrs({ viewBox: "0 0 320 270", "aria-hidden": "true" })
		.children(
			h.path.attr("d", "M37 99l29-30 20-7 6-10 45-7 107-19-29 12 51-6-21 17 42-7-59 35 33 0-48 21L57 125l35-22-58 14 29-20z"),
			h.path.class("crown").attr("d", "M58 62l-16-29 26 10 5-30 17 25 17-17-10 29z"),
			h.path.class("spark").attr("d", "M246 141l34-16-14 17 27 1-30 10M245 164l34-8"),
			// Scatter paint around the silhouette in the same pattern on every render.
			Array.from({ length: 115 }, (_, i) =>
				h.circle.key(`dot-${i}`).attrs({
					cx: (160 + Math.cos(i * 13.9) * (109 + 25 * Math.sin(i * 17))).toFixed(1),
					cy: (83 + Math.sin(i * 13.9) * (38 + 26 * Math.cos(i * 29))).toFixed(1),
					r: String(i % 11 === 0 ? 3.3 : 0.6 + (i % 6) / 5),
					fill: i % 4 ? "#22221f" : "#ff579f",
				}),
			),
			h.path.class("plate").attr("d", "M8 181 160 108 312 181 160 254Z M8 187 160 260 312 187 M8 181v6M312 181v6M160 254v6"),
			slices().map(({ d, y }, i) =>
				h.path
					.key(String(i))
					.class("slice")
					.attrs({ d, transform: `translate(160 ${y})`, "fill-rule": "evenodd" }),
			),
			h.path.class("registration").attr("d", "M12 32V14H30 M290 14H308V32 M12 238V256H30 M290 256H308V238 M6 135H18 M302 135H314"),
		);
