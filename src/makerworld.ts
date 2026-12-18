// Models from MakerWorld, brought into the studio as designs. MakerWorld shows a model, its creator, license and print
// profiles to anyone, but hands out its files only to a signed-in Bambu Lab account. So the studio keeps one sign-in,
// used for those downloads and nothing else: never to print through Bambu Cloud or to reach a printer.
// The requests are the ones Bambuddy makes (backend/app/services/model_providers/makerworld) and ha-bambulab signs in with.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { defineTool } from "@earendil-works/pi-durable";
import { int, obj, opt, str } from "@earendil-works/pi-schema";
import type { Credit, MakerWorldAccount, MakerWorldProfile, MakerWorldSignIn } from "./api.ts";
import { DATA_DIR, writeSecret } from "./auth.ts";
import { importFile } from "./imports.ts";
import { text } from "./mcp.ts";
import { MAX_UPLOAD, Refused } from "./portable.ts";
import { ownPrinters } from "./printers.ts";
import { hasSlicer, processSettings } from "./profiles.ts";
import { unzip, zipEntries } from "./zip.ts";

const API = "https://api.bambulab.com";
const WEB = "https://bambulab.com";
const FILE = join(DATA_DIR, "makerworld.json");
/** Bambuddy names itself the same way, so that Bambu can tell these requests apart. */
const HEADERS = { "User-Agent": "Brozzle (+https://github.com/peelar/brozzle)", Accept: "application/json", Referer: "https://makerworld.com/" };
/** Where MakerWorld's signed download links point. */
const FILE_HOSTS = [/^makerworld\.bblmw\.com$/, /^public-cdn\.bblmw\.com$/, /^s3\.[a-z0-9-]+\.amazonaws\.com$/, /\.s3\.[a-z0-9-]+\.amazonaws\.com$/];

export const SIGN_IN_NEEDED = "MakerWorld only lets a signed-in Bambu Lab account download models. Sign in under Settings → Printer → MakerWorld.";

type SignIn = { account: string; token: string; at: string };

function signedIn(): SignIn | undefined {
	try {
		return JSON.parse(readFileSync(FILE, "utf8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
}

export const makerWorldAccount = (): MakerWorldAccount => {
	const saved = signedIn();
	return { signedIn: !!saved, account: saved?.account ?? null };
};

export const signOut = () => rmSync(FILE, { force: true });

async function call(url: string, init: Omit<RequestInit, "headers"> & { headers?: Record<string, string> } = {}): Promise<Response> {
	try {
		return await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(30_000), headers: { ...HEADERS, ...init.headers } });
	} catch {
		throw new Refused("MakerWorld can't be reached from the studio. Check its internet connection and try again.");
	}
}

/** Bambu's own words for a refusal, such as "Incorrect account or password." */
async function reason(response: Response): Promise<string> {
	const body = (await response.json().catch(() => ({}))) as { error?: unknown; message?: unknown };
	if (response.status === 418) return "Bambu Lab asks this server for a CAPTCHA, which it can't answer. It usually stops within a few hours.";
	if (response.status === 429) return "MakerWorld asks to slow down. Try again in a minute.";
	const text = [body.error, body.message].find((value): value is string => typeof value === "string" && value.trim() !== "");
	return text?.trim().slice(0, 300) ?? `Bambu Lab answered with an error (${response.status}).`;
}

/** Sign-ins that wait for a code, by the browser that started them. Bambu's codes last minutes. */
const waiting = new Map<string, { account: string; tfaKey?: string; until: number }>();
const tries = new Map<string, number[]>();

/**
 * One step of signing in: the email and password (an empty password asks Bambu to email a code, as accounts made with
 * Google or Apple have none), or the code Bambu asked for. The password is passed on and never kept.
 */
export async function signInStep(browser: string, input: unknown): Promise<MakerWorldSignIn> {
	const { account, password, code } = (input ?? {}) as Record<string, unknown>;
	const now = Date.now();
	const recent = (tries.get(browser) ?? []).filter((time) => time > now - 60_000);
	if (recent.length >= 5) throw new Refused("Too many attempts. Try again in a minute.");
	tries.set(browser, [...recent, now]);
	const done = (token: unknown, email: string): MakerWorldSignIn => {
		if (typeof token !== "string" || !token) throw new Refused("Bambu Lab didn't sign you in. Try again.");
		waiting.delete(browser);
		writeSecret(FILE, { account: email, token, at: new Date().toISOString() } satisfies SignIn);
		return { done: true, account: email };
	};
	const post = (url: string, body: object, headers: Record<string, string> = {}) =>
		call(url, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json", ...headers } });

	if (typeof code === "string") {
		const pending = waiting.get(browser);
		if (!pending || pending.until < now) throw new Refused("The code ran out. Start again with your email.");
		if (!/^\d{4,8}$/.test(code.trim())) throw new Refused("Enter the code as digits.");
		if (pending.tfaKey === undefined) {
			const response = await post(`${API}/v1/user-service/user/login`, { account: pending.account, code: code.trim() });
			if (!response.ok) throw new Refused(await reason(response));
			return done(((await response.json()) as { accessToken?: unknown }).accessToken, pending.account);
		}
		// The authenticator's code goes to Bambu's website, which wants its CSRF cookie echoed in a header.
		const csrf = /(?:^|;\s*)bbl_csrf_token=([^;]+)/.exec((await call(`${WEB}/api/csrf`)).headers.getSetCookie().join("; "))?.[1];
		if (!csrf) throw new Refused("Bambu Lab's sign-in page didn't answer. Try again.");
		const response = await post(
			`${WEB}/api/sign-in/tfa`,
			{ tfaKey: pending.tfaKey, tfaCode: code.trim() },
			{ "x-bbl-csrf-token": csrf, Cookie: `bbl_csrf_token=${csrf}` },
		);
		if (!response.ok) throw new Refused(await reason(response));
		const body = (await response.json().catch(() => ({}))) as { accessToken?: unknown; token?: unknown };
		const cookie = /(?:^|;\s*)token=([^;]+)/.exec(response.headers.getSetCookie().join("; "))?.[1];
		return done(body.accessToken ?? body.token ?? cookie, pending.account);
	}

	if (typeof account !== "string" || !/^\S+@\S+\.\S+$/.test(account.trim())) throw new Refused("Enter the email of your Bambu Lab account.");
	const email = account.trim();
	if (typeof password !== "string" || !password) {
		const response = await post(`${API}/v1/user-service/user/sendemail/code`, { email, type: "codeLogin" });
		if (!response.ok) throw new Refused(await reason(response));
		waiting.set(browser, { account: email, until: now + 10 * 60_000 });
		return { done: false, code: "email" };
	}
	const response = await post(`${API}/v1/user-service/user/login`, { account: email, password });
	if (!response.ok) throw new Refused(await reason(response));
	const body = (await response.json()) as { accessToken?: unknown; loginType?: unknown; tfaKey?: unknown };
	if (typeof body.accessToken === "string" && body.accessToken) return done(body.accessToken, email);
	if (body.loginType === "verifyCode") {
		waiting.set(browser, { account: email, until: now + 10 * 60_000 });
		return { done: false, code: "email" };
	}
	if (typeof body.tfaKey === "string" && body.tfaKey) {
		waiting.set(browser, { account: email, tfaKey: body.tfaKey, until: now + 10 * 60_000 });
		return { done: false, code: "app" };
	}
	throw new Refused("Bambu Lab asked for a sign-in step the studio doesn't know. Try again later.");
}

/** The model and, when the link names one, the profile in `#profileId-…`. MakerWorld puts the profile's instance id there. */
export function parseLink(link: string): { design: number; instance: number | null } {
	const url = URL.parse(/^[a-z]+:\/\//i.test(link.trim()) ? link.trim() : `https://${link.trim()}`);
	if (!url || !/(?:^|\.)makerworld\.com$/i.test(url.hostname))
		throw new Refused("That isn't a MakerWorld link. Copy the address of a model's page on makerworld.com.");
	const design = /\/models\/(\d+)/.exec(url.pathname)?.[1];
	if (!design) throw new Refused("That MakerWorld link doesn't open a model. Copy the address of the model's page.");
	const instance = /profileId[-=](\d+)/.exec(url.hash)?.[1];
	return { design: Number(design), instance: instance ? Number(instance) : null };
}

type Compatibility = { devProductName?: string; nozzleDiameter?: number };
type Instance = {
	id: number;
	profileId: number;
	title: string;
	isDefault?: boolean;
	downloadCount?: number;
	extention?: { modelInfo?: { compatibility?: Compatibility; plates?: unknown[] } };
};
type Model = {
	id: number;
	title: string;
	license?: string;
	defaultInstanceId?: number;
	designCreator?: { name?: string; handle?: string };
	instances?: Instance[];
};

/** The printer a profile was made for, as the slicer names it: `Bambu Lab P1S 0.4 nozzle`. */
const printerOf = (instance: Instance) => {
	const { devProductName, nozzleDiameter } = instance.extention?.modelInfo?.compatibility ?? {};
	return devProductName && nozzleDiameter ? `Bambu Lab ${devProductName} ${nozzleDiameter} nozzle` : null;
};

/**
 * The profile to download: the one the link or the person names, else the creator's default. Profiles of one model
 * may hold different parts, so when the default isn't for a connected printer but others are, the person chooses.
 * `fits` says whether its settings are for one of the printers; otherwise only its shape is used.
 */
export function chooseProfile(model: Model, named: number | null, printers: string[]): { instance: Instance; fits: boolean } | { choose: Instance[] } {
	const instances = model.instances ?? [];
	const fits = (instance: Instance) => printers.includes(printerOf(instance) ?? "");
	const chosen = named === null ? undefined : instances.find(({ id, profileId }) => id === named || profileId === named);
	if (named !== null && !chosen) throw new Refused("That MakerWorld link names a print profile the model doesn't have any more.");
	const main = chosen ?? instances.find(({ id, isDefault }) => id === model.defaultInstanceId || isDefault) ?? instances[0];
	if (!main) throw new Refused("This MakerWorld model has no files to download.");
	const others = instances.filter((instance) => instance !== main && fits(instance));
	if (chosen || fits(main) || !others.length) return { instance: main, fits: fits(main) };
	return { choose: [...others.toSorted((a, b) => (b.downloadCount ?? 0) - (a.downloadCount ?? 0)).slice(0, 5), main] };
}

/** The print settings of a profile that the studio's slicing takes, as the creator set them. */
const KEPT = [
	"layer_height",
	"wall_loops",
	"top_shell_layers",
	"bottom_shell_layers",
	"sparse_infill_density",
	"sparse_infill_pattern",
	"enable_support",
	"support_type",
	"brim_type",
];
export function profileSettings(file: Buffer): Record<string, string> {
	const entry = zipEntries(file).find(({ name }) => name === "Metadata/project_settings.config");
	if (!entry) return {};
	let config: Record<string, unknown>;
	try {
		config = JSON.parse(unzip(entry, 16 * 1024 * 1024).toString("utf8"));
	} catch {
		return {};
	}
	const known = hasSlicer() ? processSettings() : undefined;
	return Object.fromEntries(
		KEPT.flatMap((name) => {
			const value = Array.isArray(config[name]) ? (config[name] as unknown[])[0] : config[name];
			return typeof value === "string" && value.length < 40 && (!known || known.has(name)) ? [[name, value]] : [];
		}),
	);
}

async function download(url: string): Promise<Buffer> {
	const host = URL.parse(url)?.hostname ?? "";
	if (!URL.parse(url)?.protocol.startsWith("https") || !FILE_HOSTS.some((pattern) => pattern.test(host)))
		throw new Refused("MakerWorld sent a download link the studio doesn't trust.");
	// The link is signed in its query. The sign-in doesn't go along.
	const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(120_000), headers: { "User-Agent": HEADERS["User-Agent"] } }).catch(
		() => {
			throw new Refused("MakerWorld's file didn't download. Try again.");
		},
	);
	if (!response.ok || !response.body) throw new Refused(`MakerWorld's file didn't download (${response.status}). Try again.`);
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of response.body) {
		size += chunk.length;
		if (size > MAX_UPLOAD) throw new Refused("This model is larger than 64 MB, more than the studio imports.");
		chunks.push(Buffer.from(chunk));
	}
	return Buffer.concat(chunks);
}

export type Imported = { design_id: string; version: number; name: string; size_mm?: number[]; credit: Credit; plates: number };
/** The profiles the person chooses from, with whether each comes with settings for their printer. */
export type Choice = { choose: MakerWorldProfile[] };

/** Saves a MakerWorld model as a design, crediting its creator. A second import of the same profile answers the first. */
export async function importMakerWorld(link: string, author: string, profile: number | null = null): Promise<Imported | Choice> {
	const { design, instance: named } = parseLink(link);
	const answer = await call(`${API}/v1/design-service/design/${design}`);
	if (answer.status === 404) throw new Refused("MakerWorld has no such model. It may have been taken down.");
	if (!answer.ok) throw new Refused(await reason(answer));
	const model = (await answer.json()) as Model;
	const printers = ownPrinters().map((printer) => printer.profile);
	const picked = chooseProfile(model, profile ?? named, printers);
	if ("choose" in picked)
		return {
			choose: picked.choose.map((instance) => ({
				id: instance.id,
				title: instance.title.trim(),
				printer: printerOf(instance)?.replace(/^Bambu Lab /, "") ?? null,
				settings: printers.includes(printerOf(instance) ?? ""),
				default: instance.id === model.defaultInstanceId || !!instance.isDefault,
			})),
		};
	const { instance, fits } = picked;

	const creator = model.designCreator?.name || model.designCreator?.handle || "Unknown creator";
	const saved = signedIn();
	if (!saved) throw new Refused(`Found “${model.title}” by ${creator}. ${SIGN_IN_NEEDED}`);
	const link3mf = await call(`${API}/v1/design-service/instance/${instance.id}/f3mf?type=download`, { headers: { Authorization: `Bearer ${saved.token}` } });
	if (link3mf.status === 401) throw new Refused("The MakerWorld sign-in ran out. Sign in again under Settings → Printer → MakerWorld.");
	if (!link3mf.ok) throw new Refused(await reason(link3mf));
	const { url } = (await link3mf.json()) as { url?: unknown };
	if (typeof url !== "string" || !url) throw new Refused("MakerWorld gave no file for this profile. Try another profile of the model.");
	const file = await download(url);

	const credit: Credit = {
		site: "MakerWorld",
		url: `https://makerworld.com/models/${design}#profileId-${instance.id}`,
		title: model.title,
		creator,
		creatorUrl: model.designCreator?.handle ? `https://makerworld.com/@${encodeURIComponent(model.designCreator.handle)}` : null,
		license: model.license || "No license given",
		profile: fits ? { title: instance.title, printer: printerOf(instance)!, settings: profileSettings(file) } : null,
	};
	const imported = await importFile(file, {
		file_name: `${model.title.replace(/[\\/]/g, " ")}.3mf`,
		name: model.title,
		note: fits ? `Imported from MakerWorld with the print profile “${instance.title}”.` : "Imported from MakerWorld, the shape only.",
		request: `makerworld:${design}:${instance.id}`,
		author,
		credit,
	});
	return { ...imported, credit, plates: instance.extention?.modelInfo?.plates?.length ?? 1 };
}

export const importMakerWorldTool = defineTool({
	name: "import_makerworld",
	description:
		"Save a MakerWorld model as a design, from the address of its page. Takes the creator's print profile made for the user's printer when the model has one, else only the shape. Keeps the creator and license with the design. Prints nothing. When the model's profiles hold different parts, it lists them instead: ask the user with ask_choice, then call again with the profile they chose.",
	parameters: obj({
		link: str({ description: "The makerworld.com address the user gave, with its #profileId when it has one" }),
		profile: opt(int({ description: "The id of a profile from the list this tool gave" })),
	}),
	replay: "safe",
	execute: async ({ link, profile }, tool) => {
		const imported = await importMakerWorld(link, "agentName" in tool && typeof tool.agentName === "string" ? tool.agentName : "Brozzle", profile ?? null);
		if ("choose" in imported) return text({ choose_profile: imported.choose });
		const { design_id, version, name, size_mm, credit, plates } = imported;
		return text({
			design_id,
			version,
			name,
			size_mm,
			creator: credit.creator,
			license: credit.license,
			page: credit.url,
			print_profile: credit.profile && { name: credit.profile.title, made_for: credit.profile.printer, slice_settings: credit.profile.settings },
			...(plates > 1 ? { plates } : {}),
		});
	},
});
