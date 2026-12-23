import { defineTool } from "@earendil-works/pi-durable";
import { arr, num, obj, str } from "@earendil-works/pi-schema";
import type { Visual } from "./api.ts";
import { listDesigns, Stale } from "./designs.ts";
import { createFit, fitParameters, listFits } from "./fit.ts";
import { text } from "./mcp.ts";
import { Refused } from "./portable.ts";

// The transcript carries references only. The client looks up the current record in this workspace.
export const show = (visual: Visual, value: unknown) => ({ ...text(value), details: { visual } });
const target = {
	design: str({ minLength: 1, description: "Saved design id from list_designs" }),
	version: num({ minimum: 1, description: "Saved version number" }),
};

export const showChecks = defineTool({
	name: "show_checks",
	description: "Show the automatic geometry checks of a saved version, its editable widths and its fit test results.",
	parameters: obj(target),
	replay: "safe",
	execute: async ({ design, version }) => {
		const item = (await listDesigns()).find((d) => d.id === design)?.versions.find((v) => v.number === version);
		if (!item) return text("No such saved version.", true);
		const fits = (await listFits(design)).filter((f) => f.version === version || f.result?.version === version);
		return show({ kind: "checks", design, version }, { checks: item.verification ?? null, widths_mm: await fitParameters(design, version), fits });
	},
});

/** When a chat agent offers a fit test. `method` is what it calls the tool below. */
export const offerFitTest = (method: string) =>
	`When a real object must go into a rectangular opening and a wrong size would waste the print, such as a cable plug through a case wall, say so once the design is saved and offer a test strip as a suggested reply. When the user agrees or asks for one, pick the sizes from the design and call ${method}. Don't offer it for a part without such an opening, or once a strip showed what fits.`;

export const proposeFit = defineTool({
	name: "propose_fit_test",
	description:
		"Make a small upright test strip for a rectangular opening that a real object goes into, such as a plug through a case wall. Shows a card with three labelled openings of the widths you choose. Only for a parameter that is the width of such an opening, never a thickness, radius or outside size. No print or design change. The person chooses the result.",
	parameters: obj({
		...target,
		label: str({
			minLength: 1,
			maxLength: 60,
			description: "What goes into the opening, in the user's words and language, e.g. USB-C plug. Never a parameter name",
		}),
		parameter: str({ minLength: 1, description: "Exact independent width parameter from the design" }),
		widths: arr(num({ minimum: 2, maximum: 60 }), { minItems: 3, maxItems: 3, description: "Ascending widths, at least 0.1 mm apart" }),
		height: num({ minimum: 2, maximum: 60, description: "Opening height in mm" }),
		wall: num({ minimum: 1.2, maximum: 10, description: "Wall thickness in mm" }),
	}),
	replay: "safe",
	executionMode: "sequential",
	execute: async ({ label, ...request }, tool) => {
		try {
			const fit = await createFit(request, String(tool.taskId), label);
			return show({ kind: "fit", design: fit.design, version: fit.version, id: fit.id }, fit);
		} catch (error) {
			if (error instanceof Refused || error instanceof Stale) return text(error.message, true);
			throw error;
		}
	},
});
