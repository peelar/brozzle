// What the names of files say about the designs they came from, for the studio and its pages.
import type { Design } from "./api.ts";

/** A strip that tests a fit, whose file is named after the whole design. */
const STRIP = /^(.+)-fit-[a-f0-9]{8}(?=\.|$)/i;

/** The design a library file or print came from, by the name `writeVersion` gave it. */
export function designOf(filename: string | null | undefined, designs: readonly Design[]): { id: string; version: number } | null {
	// A fit strip must never show the picture of the entire part at approval.
	if (STRIP.test(filename ?? "")) return null;
	const [, id, version] = /^(.+)-v(\d+)(?:[._ ]|$)/.exec(filename ?? "") ?? [];
	return designs.some((design) => design.id === id) ? { id: id!, version: Number(version) } : null;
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
	/** The design's page, while the design is there. */
	design: { id: string; version: number } | null;
	picture: string | null;
	/** It came from a design that isn't there any more. */
	isDeleted: boolean;
};

/** `design` is the version the file was made from, when that is known. Without `designs`, they are still loading. */
export function subjectOf(file: string, design: { id: string; version: number } | null | undefined, designs: readonly Design[] | null): Subject {
	const strip = STRIP.exec(file)?.[1];
	if (strip) {
		const whole = subjectOf(strip, design ?? designOf(strip, designs ?? []), designs);
		return { ...whole, name: `Fit strip · ${whole.name}`, picture: null };
	}
	const saved = design && designs?.find(({ id }) => id === design.id);
	const version = saved?.versions.find(({ number }) => number === design?.version);
	return saved && version
		? { name: `${saved.name} v${version.number}`, design: { id: saved.id, version: version.number }, picture: version.pictures[0] ?? null, isDeleted: false }
		: { name: inWords(file), design: null, picture: null, isDeleted: !!design && designs !== null };
}

/** Prints from before the studio kept the design with the file are told by the file's name. */
export const printSubject = (
	{ facts, local }: { facts: { file: string }; local?: { source?: { design: string; version: number } } },
	designs: readonly Design[] | null,
): Subject =>
	subjectOf(facts.file, local ? local.source && { id: local.source.design, version: local.source.version } : designOf(facts.file, designs ?? []), designs);
