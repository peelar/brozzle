// Tools that ask for input or suggest what the person could do next.
import { defineDoc, defineSignal, defineTool } from "@earendil-works/pi-durable";
import { arr, bool, num, obj, opt, str } from "@earendil-works/pi-schema";
import type { Ask } from "./api.ts";
import { listDesigns } from "./designs.ts";
import { text } from "./mcp.ts";
import { ProjectsDoc } from "./projects.ts";

export const Measurements = defineSignal({
	name: "studio.measurements",
	version: 1,
	schema: obj({ skip: bool(), photoEstimates: opt(arr(bool(), { maxItems: 8 })), values: arr(num(), { maxItems: 8 }) }),
});
/** A drawing over a view of a design, fitted for the model. None when the person closed it. */
export const Drawing = defineSignal({
	name: "studio.drawing",
	version: 1,
	schema: obj({ skip: bool(), data: opt(str()), mimeType: opt(str()) }),
});
/** The option the person picked, by index, or none when he answered in a message of his own. */
export const Choice = defineSignal({ name: "studio.choice", version: 1, schema: obj({ index: opt(num()) }) });
/** Whether the person took up a project offer. None when he answered in a message of his own. */
export const ProjectOffer = defineSignal({ name: "studio.project-offer", version: 1, schema: obj({ accept: opt(bool()) }) });
/**
 * The call that showed this chat's project offer, so that the agent offers once. A message of the user's that mentions a
 * project clears it, since then they brought it up.
 */
export const OfferDoc = defineDoc<{ by: string | null }>({
	kind: "studio.project-offer",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ by: null }),
	checkpointWhen: () => false,
});
/** Whether a message brings up projects, in English, Polish, German, French and the like. */
export const mentionsProject = (text: string) => /\bpro[jy]e[ck]?t/i.test(text);
/** The letters a question's options go by. */
export const LETTERS = ["A", "B", "C", "D"];

const target = {
	design: str({ minLength: 1, description: "Saved design id from list_designs" }),
	version: num({ minimum: 1, description: "Saved version number" }),
};

export const askDimensions = defineTool({
	name: "ask_dimensions",
	description:
		"Pause for one optional form that asks for sizes of the things a part must fit, such as a drawer, a display or a shelf. Each field names its object. All in mm. Give suggested only for a typical size the user can confirm. Set photo when the user has the object at hand but no ruler: the form opens on measuring it from a photo with a paper square of known size.",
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
		photo: opt(bool()),
	}),
	replay: "safe",
	executionMode: "sequential",
	execute: async (args, tool, context) => {
		const answer = await tool.readSignal(Measurements, "fit", context);
		if (answer?.kind !== "value") {
			await tool.details({ ...args, task: String(tool.taskId) } satisfies Omit<Extract<Ask, { tool: "ask_dimensions" }>, "tool">, context);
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

export const askMarkup = defineTool({
	name: "ask_markup",
	description:
		"Pause while the user turns a saved version in 3D and draws on it, to show you where they mean, such as where it is too tight. Returns the drawing.",
	parameters: obj({
		...target,
		request: str({ minLength: 1, maxLength: 120, description: "What to draw, in the user's language, e.g. Draw where it's too tight" }),
	}),
	replay: "safe",
	executionMode: "sequential",
	execute: async (args, tool, context) => {
		const answer = await tool.readSignal(Drawing, "markup", context);
		if (answer?.kind !== "value") {
			const saved = (await listDesigns()).find((d) => d.id === args.design)?.versions.some((v) => v.number === args.version);
			if (!saved) return text("No such saved version.", true);
			await tool.details({ ...args, task: String(tool.taskId) } satisfies Omit<Extract<Ask, { tool: "ask_markup" }>, "tool">, context);
			return { kind: "sleep", signals: [Drawing.key("markup")] };
		}
		const { skip, data, mimeType } = answer.value;
		if (skip || !data || !mimeType) return text("The user closed it without drawing.");
		return {
			output: [
				{ type: "text" as const, text: `The user's drawing on ${args.design} v${args.version}, in pink over the model as they turned it:` },
				{ type: "image" as const, data, mimeType },
			],
			isError: false,
		};
	},
});

export const askChoice = defineTool({
	name: "ask_choice",
	description:
		"Pause for the user to pick one of 2 to 4 distinct options, shown as buttons A to D, such as two ways to fix a part. The user can also answer in their own words. Returns the pick.",
	parameters: obj({
		question: str({ minLength: 1, maxLength: 200, description: "The question, in the user's language" }),
		options: arr(str({ minLength: 1, maxLength: 80, description: "One short option, without its letter" }), { minItems: 2, maxItems: 4 }),
	}),
	replay: "safe",
	executionMode: "sequential",
	execute: async (args, tool, context) => {
		const answer = await tool.readSignal(Choice, "choice", context);
		if (answer?.kind !== "value") {
			await tool.details({ ...args, task: String(tool.taskId) } satisfies Omit<Extract<Ask, { tool: "ask_choice" }>, "tool">, context);
			return { kind: "sleep", signals: [Choice.key("choice")] };
		}
		const { index } = answer.value;
		if (index === undefined) return text("The user answered in a message of their own instead of picking an option.");
		return text(`The user chose ${LETTERS[index]}: ${args.options[index]}`);
	},
});

export const suggestReplies = defineTool({
	name: "suggest_replies",
	description:
		"Offer optional follow-up buttons for this answer when a concrete next step would save typing. Each button fills an editable message; nothing is sent or done. Use the print approval card for starting a print and ask_choice for decisions needed to finish the current request.",
	parameters: obj({
		replies: arr(str({ minLength: 1, maxLength: 90, description: "A short message in the user's voice and language, such as Retry slicing the board" }), {
			minItems: 1,
			maxItems: 2,
		}),
	}),
	replay: "safe",
	execute: async () => text("Suggested replies are available after the answer. No action was taken."),
});

export const offerProject = defineTool({
	name: "offer_project",
	description:
		"Pause on a card that offers to keep this chat's build in a project, with a Create project button, or Add to the project when you pass an existing one, and Not now. Saves nothing: when the user taps yes, call save_project. Returns the answer.",
	parameters: obj({
		name: str({ minLength: 1, maxLength: 120, description: "Name you suggest for a new project, e.g. Air Cube. Ignored when project is set" }),
		project: str({ maxLength: 36, description: "Id of an existing project from list_projects to add to, or empty for a new project" }),
		contents: str({ minLength: 1, maxLength: 200, description: "What the project would hold, in the user's language, e.g. 4 sensors and the case v1" }),
	}),
	replay: "safe",
	executionMode: "sequential",
	execute: async (args, tool, context) => {
		const answer = await tool.readSignal(ProjectOffer, "offer", context);
		const existing = args.project && (await tool.snapshot(ProjectsDoc, context))?.projects.find(({ id }) => id === args.project);
		if (args.project && !existing) return text("No such project. Read list_projects for its id, or leave project empty for a new one.", true);
		const name = existing ? existing.name : args.name;
		if (answer?.kind !== "value") {
			// The same call runs again after a restart, and may show its card again.
			const by = String(tool.taskId);
			const offered = await tool.commit(async (tx) => {
				const doc = await tx.doc(OfferDoc, tool.conversationId);
				if (doc.by && doc.by !== by) return true;
				doc.by = by;
				return false;
			}, context);
			if (offered) return text("Already offered in this chat, and the user hasn't brought up projects since. Nothing is shown or saved.");
			await tool.details(
				{ name, project: args.project, contents: args.contents, task: String(tool.taskId) } satisfies Omit<Extract<Ask, { tool: "offer_project" }>, "tool">,
				context,
			);
			return { kind: "sleep", signals: [ProjectOffer.key("offer")] };
		}
		const { accept } = answer.value;
		if (accept === undefined) return text("The user answered in a message of their own instead of tapping. Nothing is saved.");
		if (!accept) return text("The user tapped Not now. Nothing is saved.");
		return text(`The user tapped ${existing ? `Add to “${name}”` : `Create project “${name}”`}. Nothing is saved yet.`);
	},
});
