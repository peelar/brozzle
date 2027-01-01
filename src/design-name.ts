// What the names of files say about the designs they came from, for the studio and its pages.
import type { Design, DesignRef, SavedVersion } from "./api.ts";

/** What `writeVersion` calls the files of a version or a plate of it, without the extension. */
export const fileNameOf = ({ id, version, plate }: DesignRef) => `${id}-v${version}${plate === undefined ? "" : `-plate-${plate}`}`;

/** A strip that tests a fit, whose file is named after the whole design. */
const STRIP = /^(.+)-(fit|sample)-[a-f0-9]{8}(?=\.|$)/i;

/** The design a library file or print came from, by the name `writeVersion` gave it. */
export function designOf(filename: string | null | undefined, designs: readonly Design[]): DesignRef | null {
	// A fit strip must never show the picture of the entire part at approval.
	if (STRIP.test(filename ?? "")) return null;
	const [, id, version, plate] = /^(.+)-v(\d+)(?:-plate-(\d+))?(?:[._ ]|$)/.exec(filename ?? "") ?? [];
	return designs.some((design) => design.id === id) ? { id: id!, version: Number(version), ...(plate && { plate: Number(plate) }) } : null;
}

/** A file's name as words: "Desk hook v2" for `desk-hook-v2.gcode.3mf`. */
const inWords = (file: string) => {
	const words = file
		.replace(/(?:\.gcode)?\.[a-z0-9]{1,5}$/i, "")
		.replace(/[-_\s]+/g, " ")
		.trim();
	return words ? words[0]!.toUpperCase() + words.slice(1) : file;
};

/** A name from the CAD program as words: "corner rad" for `cornerRad`, "USB width" for `USBWidth`, "part 2" for `Body2`. */
export const cadWords = (name: string) =>
	name
		.replace(/^Body(?=\d+$)/, "part ")
		.replaceAll("_", " ")
		.replace(/([a-z\d])([A-Z])/g, "$1 $2")
		.replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
		.replace(/(?<= )[A-Z](?=[a-z])/g, (letter) => letter.toLowerCase());

/** The CAD names within a sentence of the design checks, as words. */
export const wordedCheck = (detail: string) =>
	detail.replace(/\b(?:Body\d+|[A-Za-z\d]+(?:_[A-Za-z\d]+)+|[a-z]+[A-Z]\w*)\b/g, cadWords).replace(/^[a-z]/, (letter) => letter.toUpperCase());

/** What a slice or a print is of, as a person knows it. */
export type Subject = {
	name: string;
	/** The name of the plate, when it is one of several. `name` ends with it. */
	plate?: string;
	/** The design's page, while the design is there. */
	design: DesignRef | null;
	picture: string | null;
	/** It came from a design that isn't there any more. */
	isDeleted: boolean;
	/** The design has colors, which a print doesn't get. */
	isColored?: true;
	/** Only a strip of the design, to test a fit. Showing the whole design for it would mislead. */
	isStrip?: true;
};

/** `design` is the version the file was made from, when that is known. Without `designs`, they are still loading. */
export function subjectOf(file: string, design: DesignRef | null | undefined, designs: readonly Design[] | null): Subject {
	const [, strip, kind] = STRIP.exec(file) ?? [];
	if (strip) {
		const { isColored: _isColored, ...whole } = subjectOf(strip, design ?? designOf(strip, designs ?? []), designs);
		return { ...whole, name: `${kind === "sample" ? "Fit samples" : "Fit strip"} · ${whole.name}`, picture: null, isStrip: true };
	}
	const saved = design && designs?.find(({ id }) => id === design.id);
	const version = saved?.versions.find(({ number }) => number === design?.version);
	if (!saved || !version) return { name: inWords(file), design: null, picture: null, isDeleted: !!design && designs !== null };
	const name = `${saved.name} v${version.number}`;
	if (design?.plate === undefined)
		return {
			name,
			design: { id: saved.id, version: version.number },
			picture: version.pictures[0] ?? null,
			isDeleted: false,
			...(version.paint && { isColored: true as const }),
		};
	const plate = version.plates?.find(({ number }) => number === design.plate);
	const plateName = plate?.name ?? `Plate ${design.plate}`;
	// Never the picture of the whole design, which is more than this prints.
	return {
		name: `${name} · ${plateName}`,
		plate: plateName,
		design,
		picture: plate?.picture ?? null,
		isDeleted: false,
		...(plate?.paint && { isColored: true as const }),
	};
}

/** The version or plate that a sliced file says it was made from. */
export const refOf = ({ design, version, plate }: SavedVersion): DesignRef => ({ id: design, version, ...(plate !== undefined && { plate }) });

/** Prints from before the studio kept the design with the file are told by the file's name. */
export const printSubject = ({ facts, local }: { facts: { file: string }; local?: { source?: SavedVersion } }, designs: readonly Design[] | null): Subject =>
	subjectOf(facts.file, local ? local.source && refOf(local.source) : designOf(facts.file, designs ?? []), designs);
