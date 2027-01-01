import type { Html } from "effect/ui/html";
import type { FitTest } from "../../src/api.ts";

/** A second copy can be printed with a different setup. Let the owner identify the one they tried. */
export function FitConditions<M>(
	h: Html.H<M>,
	{ test, selected }: { test: FitTest; selected: string },
	{ Selected }: { Selected: (input: { job: string }) => M },
) {
	if (!test.jobs?.length) return;
	const setup = test.jobs.find((j) => j.job === selected);
	return h.label.class("field").children(
		"Which print did you try?",
		h.select
			.value(selected)
			.on("change", ({ value }) => Selected({ job: value }))
			.children(
				h.option.attr("value", "").children("Another print or unsure"),
				test.jobs.map(({ job, printer, material }) =>
					h.option
						.key(job)
						.attrs({ value: job, selected: selected === job ? "" : undefined })
						.children(["#" + job, printer, material].join(" · ")),
				),
			),
		setup &&
			h.span
				.class("meta")
				.children(
					[new Date(setup.at).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" }), setup.nozzle + " mm nozzle", setup.layer + " layers"].join(
						" · ",
					),
				),
	);
}
