import { arr, int, lit, num, obj, oneOf, opt, str, union, type Static } from "@earendil-works/pi-schema";

const region = {
	name: str({ pattern: "\\S", maxLength: 80 }),
	at: arr(num({ minimum: -100000, maximum: 100000 }), { minItems: 3, maxItems: 3 }),
	size: arr(num({ minimum: 0.001, maximum: 1000 }), { minItems: 3, maxItems: 3 }),
};
const boxes = arr(
	union([
		obj({ ...region, kind: oneOf(["material", "clear", "no_support"]) }),
		obj({ ...region, kind: lit("walls"), along: oneOf(["x", "y", "z"]), lines: opt(int({ minimum: 1, maximum: 16 })) }),
	]),
	{
		minItems: 1,
		maxItems: 12,
		description:
			"Check the final G-code in small critical boxes, in model mm before rotation. at is the minimum XYZ corner, size the XYZ spans. material requires a model extrusion in each layer through the box. walls requires continuous wall lines (default 2) across it along the named axis in the bed plane. clear excludes all plastic, no_support excludes support. Put boxes inside features and gaps, away from their edges.",
	},
);
export const toolpathFields = { toolpaths: opt(boxes) };
export type ToolpathTargets = { toolpaths?: Static<typeof boxes> };
