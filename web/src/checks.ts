import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { Verification } from "../../src/api.ts";
import { NewFit, NewFitProps } from "./fit.ts";
import { ModelView } from "./model-view.ts";
import { wire } from "./studio.ts";

const titles = { thickness: "Wall thickness", overhang: "Overhangs", interference: "Overlap", dimensions: "Dimensions", holes: "Holes" };
const labels = { warning: "Review", pass: "Passed", unknown: "Incomplete" };
const Actions = UiSchema.TaggedEnum({ Locate: { index: Schema.Number } });

export const Checks = Html.component({
	name: "GeometryChecks",
	props: Schema.Struct({ report: wire<Verification>(), stl: Schema.String, version: Schema.Number, fit: Schema.optional(NewFitProps) }),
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
			version,
			fit,
		} = h.props;
		const review = checks.some((c) => c.status !== "pass");
		return h.details
			.class("geometry-checks")
			.attrs({ open: review ? "" : undefined })
			.children(
				h.summary.children(
					"Design checks",
					h.span.class("meta").children(`v${version} · ${checks.filter((c) => c.status === "pass").length}/${checks.length} passed`),
				),
				checks.map(({ kind, detail, status, point, body, face }, index) =>
					h.div
						.key(String(index))
						.class("finding")
						.children(
							h.div.children(h.strong(titles[kind]), h.span.class("check-label", "check-" + status).children(labels[status])),
							h.p(detail),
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
									ModelView(h, { stl, point, view: stl, label: titles[kind] + " location" }, []),
									h.p
										.class("meta")
										.children(
											[body, face !== undefined && "Face " + face, point.map((n) => Number(n.toFixed(2))).join(", ") + " mm"].filter(Boolean).join(" · "),
										),
								),
						),
				),
				h.p.class("meta").children(engine, " · Geometry only"),
				fit && NewFit(h, { key: stl + "/fit", props: fit }),
			);
	},
});
