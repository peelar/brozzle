// Tools that ask for input or suggest what the person could do next.
import { defineDoc, defineSignal, defineTool } from "@earendil-works/pi-durable";
import { arr, bool, num, obj, opt, str } from "@earendil-works/pi-schema";
import type { Ask } from "./api.ts";
import { listDesigns } from "./designs.ts";
import { text } from "./mcp.ts";
import { sizesOf } from "./part-sizes.ts";
import { measurePart, outdated, partToMeasure } from "./parts.ts";
import { Refused } from "./portable.ts";
import { ProjectsDoc } from "./projects.ts";
import { tellQuestion } from "./replies.ts";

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

const target = {
	design: str({ minLength: 1, description: "Saved design id from list_designs" }),
	version: num({ minimum: 1, description: "Saved version number" }),
};

export const askDimensions = defineTool({
	name: "ask_dimensions",
	description:
		"Pause for one optional form that asks for sizes of the things a part must fit, such as a drawer, a display or a shelf. Each field names its object. All in mm. Give suggested only for a typical size the user can confirm. Set photo when the user has the object at hand but no ruler: the form opens on measuring it from a photo with a paper square of known size. To measure a bought part of a project, set part, and size on each field: the answers are kept with the part as the user's own, and returned.",
	parameters: obj({
		title: str({ minLength: 1, maxLength: 80, description: "What to measure, e.g. Your drawer" }),
		fields: arr(
			obj({
				object: str({ minLength: 1, maxLength: 40, description: "The thing measured, e.g. Drawer" }),
				label: str({ minLength: 1, maxLength: 60, description: "The size, e.g. Inside width" }),
				suggested: opt(num({ minimum: 0.01, maximum: 100000, description: "Ignored with part, whose saved size shows as a hint" })),
				size: opt(str({ maxLength: 80, description: "With part: the name of the size as save_part returned it, e.g. Height or USB-C sticks out" })),
			}),
			{ minItems: 1, maxItems: 8 },
		),
		part: opt(obj({ project: str({ maxLength: 36 }), id: str({ maxLength: 80 }) })),
		photo: opt(bool()),
	}),
	replay: "safe",
	executionMode: "sequential",
	execute: async (args, tool, context) => {
		const answer = await tool.readSignal(Measurements, "fit", context);
		if (answer?.kind !== "value") {
			let { fields } = args;
			if (args.part) {
				try {
					const { projects } = (await tool.snapshot(ProjectsDoc, context))!;
					const reference = partToMeasure(
						projects,
						args.part,
						fields.map(({ size }) => size),
					);
					const known = new Map(sizesOf(reference).map((size) => [size.name, size.value]));
					fields = fields.map((field) => ({ ...field, suggested: known.get(field.size!)! }));
				} catch (error) {
					if (error instanceof Refused) return text(error.message, true);
					throw error;
				}
			}
			await tellQuestion(tool, `It asks you to measure: ${args.title}`);
			await tool.details({ ...args, fields, task: String(tool.taskId) } satisfies Omit<Extract<Ask, { tool: "ask_dimensions" }>, "tool">, context);
			return { kind: "sleep", signals: [Measurements.key("fit")] };
		}
		if (answer.value.skip) return text("The user skipped measurements. Use editable estimates.");
		// A form asked before fields named their object has none.
		const sizes = args.fields.map(
			({ object, label }, i) =>
				`${object ? `${object} ${label.toLowerCase()}` : label} ${answer.value.values[i]} mm${answer.value.photoEstimates?.[i] ? " (photo estimate)" : ""}`,
		);
		const { part } = args;
		if (!part) return text(sizes.join(" · "));
		const kept = args.fields.map(({ size }, i) => ({
			name: size!,
			value: answer.value.values[i]!,
			by: answer.value.photoEstimates?.[i] ? ("photo" as const) : ("you" as const),
		}));
		try {
			const { project, name } = await tool.commit((tx) => measurePart(tx, part, kept), context);
			const old = Object.entries(await outdated(project, name)).map(([what, of]) => `${what}: ${of.join(", ")}`);
			return text([sizes.join(" · "), ...old].join("\n"));
		} catch (error) {
			if (error instanceof Refused) return text(`${sizes.join(" · ")}\n${error.message}`, true);
			throw error;
		}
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
			await tellQuestion(tool, `It asks you to draw on the model: ${args.request}`);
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

/** When to call suggest_replies. Part of what every chat agent knows, whichever provider runs it. */
export const REPLIES = `Whenever your message asks the user something and you can name the few answers they are likely to give, call suggest_replies with those answers, so they can tap one. This includes a small question at the end of a longer message: which of two ways, which material, yes or no. When you made, changed or sliced something, or report a blocker you cannot resolve, call it with the next step they would ask for: one by default, or two when both are useful. Name the part or version when it matters, such as “Retry slicing the board” after a timeout or “Prepare the board for printing” once its design is ready.
Leave it out when you only answered the user's question and ask nothing back; when only they know the answer, such as what to make, a name or a measurement; when a form, drawing request, project offer, race offer or print approval card already asks; and when a reply would add nothing, such as thanks, OK or tell me more.`;

export const suggestReplies = defineTool({
	name: "suggest_replies",
	description:
		"Show one to four replies the user can tap under your message, instead of typing: the likely answers to the question it asks, or the next step they would ask for. Call it once, just before you write that message. A tap sends the reply as the user's own message; they can always type another. A reply never starts a print, only the approval card does.",
	parameters: obj({
		replies: arr(
			str({
				minLength: 1,
				maxLength: 90,
				description: "A short message in the user's voice and language that makes sense by itself, such as Matte PETG or Retry slicing the board",
			}),
			{
				minItems: 1,
				maxItems: 4,
			},
		),
	}),
	replay: "safe",
	execute: async () => text("The replies show under your message once your turn ends. Write that message now, with the question if you ask one."),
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
			await tellQuestion(tool, `It offers to keep this in a project: ${name}`);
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
