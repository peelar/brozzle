import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { Paint, PlateArea, Verification } from "../../src/api.ts";
import { wordedCheck } from "../../src/design-name.ts";
import { ModelView } from "./model-view.ts";
import { wire } from "./studio.ts";

const titles = {
	visual: "Visual review",
	mechanics: "Mechanical estimate",
	toolpath: "Sliced layers",
	length: "Required size",
	match: "Linked size",
	clearance: "Free space",
	motion: "Moving parts",
	assembly: "Assembly",
	floating: "Unsupported starts",
	stability: "Balance",
	warping: "Corner lift",
	thickness: "Wall thickness",
	overhang: "Overhangs",
	interference: "Overlap",
	dimensions: "Dimensions",
	holes: "Holes",
};
const labels = { warning: "Review", pass: "Passed", unknown: "Uncertain" };
const Actions = UiSchema.TaggedEnum({ Locate: { index: Schema.Number } });

export const Checks = Html.component({
	name: "GeometryChecks",
	props: Schema.Struct({
		report: wire<Verification>(),
		stl: Schema.String,
		plates: Schema.optional(wire<readonly PlateArea[]>()),
		paint: Schema.optional(wire<readonly Paint[]>()),
		version: Schema.Number,
	}),
	message: Actions,
	model: Schema.Struct({ selected: Schema.NullOr(Schema.Number) }),
	restore: false,
}).make({
	init: () => ({ selected: null }),
	update: { Locate: ($, { index }) => $.evolve({ selected: $.model.selected === index ? null : index }) },
	view: (h, { selected }) => {
		const {
			report: { checks, engine },
			stl,
			plates,
			paint,
			version,
		} = h.props;
		const notMet = checks.filter((c) => c.unmet).length;
		const warnings = checks.filter((c) => c.status === "warning" && !c.unmet).length;
		const unknown = checks.filter((c) => c.status === "unknown" && !c.unmet).length;
		const summary =
			[notMet && notMet + " not met", warnings && warnings + " to review", unknown && unknown + " uncertain"].filter(Boolean).join(" · ") ||
			checks.length + " checked";
		return h.details
			.class("geometry-checks") // Leave the open state to the browser so it survives re-renders.
			.children(
				h.summary.children("Design checks", h.span.class("meta").children(`v${version} · ${summary}`)),
				checks.map(({ kind, detail, status, unmet, point, body }, index) =>
					h.div
						.key(String(index))
						.class("finding")
						.children(
							h.div.children(
								h.strong(titles[kind]),
								h.span.class("check-label", "check-" + (unmet ? "warning" : status)).children(unmet ? "Not met" : labels[status]),
							),
							h.p(wordedCheck(detail)),
							point &&
								status !== "pass" &&
								h.button
									.class("text-button")
									.attrs({ type: "button", "aria-expanded": selected === index ? "true" : "false" })
									.on("click", Actions.Locate({ index }))
									.children(selected === index ? "Hide location" : "Locate on model"),
							point &&
								selected === index &&
								h.div.children(
									ModelView(h, { stl, plates, paint, point, view: stl, label: titles[kind] + " location" }, []),
									h.p
										.class("meta")
										.children([body && wordedCheck(body), point.map((n) => Number(n.toFixed(2))).join(", ") + " mm"].filter(Boolean).join(" · ")),
								),
						),
				),
				h.p
					.class("meta")
					.children(
						engine,
						checks.some(({ kind }) => kind === "mechanics" || kind === "toolpath" || kind === "visual") ? " · Physical fit unconfirmed" : " · Geometry only",
					),
			);
	},
});
