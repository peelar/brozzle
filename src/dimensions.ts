import { defineSignal, defineTool } from "@earendil-works/pi-durable";
import { arr, bool, num, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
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
		"Pause for one optional form with a live schematic of the part or object being fitted. All measurements in mm. Choose the closest shape. Use meaningful field labels, e.g. Phone thickness. Give plausible positive defaults for the sketch. Use other for measurements without a matching axis.",
	parameters: obj({
		title: str({ minLength: 1, maxLength: 80, description: "What to measure, e.g. Inside of the drawer" }),
		shape: oneOf(["box", "tray", "bracket", "cylinder", "tube"] as const),
		fields: arr(
			obj({
				label: str({ minLength: 1, maxLength: 60 }),
				axis: oneOf(["width", "depth", "height", "diameter", "bore", "wall", "other"] as const),
				suggested: num({ minimum: 0.01, maximum: 100000 }),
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
		const sizes = args.fields.map(({ label }, i) => label + " " + answer.value.values[i] + " mm" + (answer.value.photoEstimates?.[i] ? " (photo estimate)" : ""));
		return text([args.title, ...sizes].join(" · "));
	},
});
