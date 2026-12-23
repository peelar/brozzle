// A design as it may leave this studio or come into it: in a share link, a file, or a save from the browser.
import type { AgentModel, Effort, PlateArea } from "./api.ts";
import { areasOf, checkPlates } from "./plates.ts";

/** What people can pass on. `design` is SolidCraft's own JSON, so it stays editable. */
/** A one-off is made once; an ongoing design is one the user keeps improving. Designs saved before the rename say "product". */
export type DesignKind = "one-off" | "ongoing";
export const designKind = (value: unknown): DesignKind => (value === "ongoing" || value === "product" ? "ongoing" : "one-off");

export type Share = { brozzle: 1; name: string; kind: DesignKind; note: string; design: DesignSource; plates?: PlateArea[] };
export type DesignSource = { format: string; name?: string; params?: { name: string }[]; features: object[] } & Record<string, unknown>;

/** From none to the most, as pi-ai orders them. */
export const EFFORTS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const satisfies readonly Effort[];
const EFFORT_NAMES: Record<Effort, string> = { off: "None", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
export const effortName = (effort: Effort) => EFFORT_NAMES[effort];
/** The effort a model runs `wanted` at, the way pi-ai fits it: the next one up it takes, else the next one down. */
export function fitEffort(efforts: readonly Effort[], wanted: Effort): Effort {
	if (efforts.includes(wanted)) return wanted;
	const at = EFFORTS.indexOf(wanted);
	return EFFORTS.slice(at + 1).find((effort) => efforts.includes(effort)) ?? EFFORTS.slice(0, at).findLast((effort) => efforts.includes(effort)) ?? "off";
}

/** The shortlist, in curated order, from models the studio actually offers. */
export function recommendedAgentModels(models: readonly AgentModel[]) {
	return models.filter((m) => m.recommendation).sort((a, b) => a.recommendation!.rank - b.recommendation!.rank);
}

/** Worded for the person whose request it answers. */
export class Refused extends Error {}

export const MAX_SOURCE = 16 * 1024 * 1024;
/** A design file an MCP client uploads for import. Larger STEP files are rarely printable parts and take SolidCraft minutes. */
export const MAX_UPLOAD = 64 * 1024 * 1024;

/**
 * The parts of a design file that make its shape. Everything else stays behind: plugin data, file metadata, reference
 * pictures, notes, drawings and whatever a later SolidCraft adds. Opening a design runs no scripts; those are commands.
 */
const KEPT = [
	"format",
	"name",
	"units",
	"certify_geometry",
	"params",
	"text_params",
	"param_comments",
	"configs",
	"features",
	"marker",
	"next_id",
	"reserved_body_names",
	"deleted_feature_names",
	"components",
	"next_component_color_index",
	"occurrences",
	"assembly",
	"sheet",
	"plastic",
	"parts",
	"gears",
	"materials",
	"user_materials",
	"appearances",
	"body_components",
	"body_offsets",
	"edgeless_bodies",
	"triangle_edge_bodies",
	"hidden_bodies",
	"origin_hidden",
];

/** An import remembers the file it came from, with its folders, and a STEP file also who made it. */
const withoutOrigin = (value: unknown): unknown => {
	if (typeof value === "string") {
		if (value.startsWith("ISO-10303-21")) return value.replace(/FILE_NAME\s*\([\s\S]*?\)\s*;/, "FILE_NAME('','',(''),(''),'','','');");
		return /^(?:[a-z]:[\\/]|\\\\|\/|~\/|file:)/i.test(value) && value.length < 4096 ? value.split(/[\\/]/).at(-1) : value;
	}
	if (Array.isArray(value)) return value.map(withoutOrigin);
	if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, value]) => [key, withoutOrigin(value)]));
	return value;
};

/** The design without anything private or foreign. Throws when it isn't a design, or needs files that aren't in it. */
export function portable(source: unknown): DesignSource {
	const design = source as DesignSource;
	if (!design || typeof design !== "object" || !/^solidcraft\/\d+$/.test(String(design.format)) || !Array.isArray(design.features)) {
		throw new Refused("This isn't a SolidCraft design.");
	}
	if (design.links && Object.keys(design.links).length)
		throw new Refused("This design uses other design files. Open it in SolidCraft and break those links first.");
	return withoutOrigin(Object.fromEntries(KEPT.flatMap((key) => (Object.hasOwn(design, key) ? [[key, design[key]]] : [])))) as DesignSource;
}

export const cleanText = (value: unknown, limit: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, limit) : "");

export const makeShare = (name: string, kind: Share["kind"], note: string, design: unknown, plates?: readonly PlateArea[]): Share => ({
	brozzle: 1,
	name,
	kind,
	note,
	design: portable(design),
	...(plates?.length && { plates: areasOf(plates) }),
});

/** Reads a shared file or link, or a bare SolidCraft design. Keeps only what it knows. */
export function readShare(text: string): Share {
	if (text.length > MAX_SOURCE) throw new Refused("This design is larger than 16 MB.");
	let value: Partial<Share>;
	try {
		value = JSON.parse(text);
	} catch {
		throw new Refused("This isn't a design Brozzle can read.");
	}
	const isShare = value?.brozzle !== undefined;
	if (isShare && value.brozzle !== 1) throw new Refused("This design was shared by a newer Brozzle.");
	const design = portable(isShare ? value.design : value);
	const plates = isShare ? checkPlates(value.plates) : [];
	return {
		brozzle: 1,
		name: cleanText(isShare ? value.name : design.name, 80) || "Shared design",
		kind: designKind(value.kind),
		note: cleanText(value.note, 200),
		design,
		...(plates.length && { plates }),
	};
}
