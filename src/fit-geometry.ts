import type { FitRequest, Parameter } from "./api.ts";

/** Shared by the SolidCraft builder and the dimensioned drawing. All lengths in mm. */
export function stripGeometry({ widths, height }: Pick<Extract<FitRequest, { height: number }>, "widths" | "height" | "wall">) {
	const pitch = Math.max(12, Math.ceil(widths[2]) + 8);
	const top = 5 + height + 9;
	return { pitch, length: 3 * pitch, top, foot: Math.max(5, top / 4) };
}

/** A numeric edit would erase an expression such as "2 * wall". Offer only literal lengths. */
export function fitParameter({ name, expression, value, unit, error }: Parameter) {
	return unit === "mm" && value !== null && !error && /^\s*(?:\d+\.?\d*|\.\d+)\s*(?:mm)?\s*$/.test(expression) ? [{ name, value }] : [];
}
