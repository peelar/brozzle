import { defineSignal, defineTool } from "@earendil-works/pi-durable";
import { arr, bool, num, obj, opt, str } from "@earendil-works/pi-schema";
import type { DimensionRequest } from "./api.ts";
import { text } from "./mcp.ts";

export const Measurements = defineSignal({
	name: "studio.measurements",
	version: 1,
	schema: obj({ skip: bool(), photoEstimates: opt(arr(bool(), { maxItems: 8 })), values: arr(num(), { maxItems: 8 }) }),
});

export const askDimensions = defineTool({
	name: "ask_dimensions",
	description:
		"Pause for one optional form that asks for sizes of the things a part must fit, such as a drawer, a display or a shelf. Each field names its object. All in mm. Give suggested only for a typical size the user can confirm.",
	parameters: obj({
		title: str({ minLength: 1, maxLength: 80, description: "What to measure, e.g. Your drawer" }),
		fields: arr(
			obj({
				object: str({ minLength: 1, maxLength: 40, description: "The thing measured, e.g. Drawer" }),
				label: str({ minLength: 1, maxLength: 60, description: "The size, e.g. Inside width" }),
				suggested: opt(num({ minimum: 0.01, maximum: 100000 })),
			}),
			{ minItems: 1, maxItems: 8 },
		),
	}),
	replay: "safe",
	executionMode: "sequential",
	execute: async (args, tool, context) => {
		const answer = await tool.readSignal(Measurements, "fit", context);
		if (answer?.kind !== "value") {
			await tool.details({ ...args, task: String(tool.taskId) } satisfies DimensionRequest, context);
			return { kind: "sleep", signals: [Measurements.key("fit")] };
		}
		if (answer.value.skip) return text("The user skipped measurements. Use editable estimates.");
		// A form asked before fields named their object has none.
		const sizes = args.fields.map(
			({ object, label }, i) =>
				`${object ? `${object} ${label.toLowerCase()}` : label} ${answer.value.values[i]} mm${answer.value.photoEstimates?.[i] ? " (photo estimate)" : ""}`,
		);
		return text(sizes.join(" · "));
	},
});
