import { defineTool } from "@earendil-works/pi-durable";
import { arr, num, obj, opt, str } from "@earendil-works/pi-schema";
import type { Visual } from "./api.ts";
import { listDesigns, Stale } from "./designs.ts";
import { createFit, fitParameters, listFits } from "./fit.ts";
import { text } from "./mcp.ts";
import { recallChats } from "./memories.ts";
import { Refused } from "./portable.ts";

// The transcript carries references only. The client looks up the current record in this workspace.
export const show = (visual: Visual, value: unknown) => ({ ...text(value), details: { visual } });
const target = {
	design: str({ minLength: 1, description: "Saved design id from list_designs" }),
	version: num({ minimum: 1, description: "Saved version number" }),
};

export const showChecks = defineTool({
	name: "show_checks",
	description: "Show the automatic geometry checks of a saved version, its independent lengths and its fit test results.",
	parameters: obj(target),
	replay: "safe",
	execute: async ({ design, version }, tool, context) => {
		const item = (await listDesigns()).find((d) => d.id === design)?.versions.find((v) => v.number === version);
		if (!item) return text("No such saved version.", true);
		const recall = await recallChats(tool, context);
		const fits = (await listFits(design))
			.filter((f) => f.version === version || (recall && f.result?.version === version))
			.map(({ result, ...proposal }) => (recall ? { ...proposal, result } : proposal));
		return show({ kind: "checks", design, version }, { checks: item.verification ?? null, widths_mm: await fitParameters(design, version), fits });
	},
});

/** When a chat agent offers a fit test. `method` is what it calls the tool below. */
export const offerFitTest = (method: string) =>
	`When a wrong fit would waste a print and no compatible result settles it, offer a small test once the design is saved. If the person agrees or asks, call ${method} for three values of the independent length that controls the fit. Keep measured object dimensions fixed and adjust the clearance instead. Use sample to cut the same section from the rebuilt model for each value. Include the whole contact surface and any flexing arm and its root, with a flat base, in the intended print orientation. Choose a section that can be tried against the real object. For a simple rectangular opening use height and wall instead. Let the person record which fits. No geometry check proves physical fit.`;

export const proposeFit = defineTool({
	name: "propose_fit_test",
	description:
		"Cut three labelled fit samples from a saved design. For a bore, rail, lid or clip use sample with a crop box in model coordinates. For a rectangular opening strip omit sample and give height and wall. The person tries A, B and C and chooses whether to save a new version. No print or design change here.",
	parameters: obj({
		...target,
		label: str({
			minLength: 1,
			maxLength: 60,
			description: "Which parts fit together, in the user's words and language, e.g. USB-C plug. Never a parameter name",
		}),
		parameter: str({
			minLength: 1,
			description: "Independent length parameter in mm that controls the fit, e.g. pin_clearance. For a rectangular strip this must be the opening width.",
		}),
		widths: arr(num({ minimum: 0, maximum: 1000 }), {
			minItems: 3,
			maxItems: 3,
			description: "Three increasing parameter values in mm, at least 0.05 apart. For rectangular strips use 2–60 mm at least 0.1 apart.",
		}),
		sample: opt(
			obj({
				at: arr(num({ minimum: -100000, maximum: 100000 }), { minItems: 3, maxItems: 3, description: "Minimum XYZ corner of the section in model mm." }),
				size: arr(num({ minimum: 0.1, maximum: 300 }), {
					minItems: 3,
					maxItems: 3,
					description: "XYZ size of the section in mm, enclosing the mating surfaces at all three settings.",
				}),
				body: opt(str({ minLength: 1, maxLength: 200, description: "Body to sample. Required for designs with several bodies." })),
			}),
		),
		height: opt(num({ minimum: 2, maximum: 60, description: "Rectangular strip only. Opening height in mm" })),
		wall: opt(num({ minimum: 1.2, maximum: 10, description: "Rectangular strip only. Wall thickness in mm" })),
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
