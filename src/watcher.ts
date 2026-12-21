// Watches the prints on the studio's own printers through their cameras, and raises an alert when one seems to fail.
// It only looks: it never pauses, stops or changes a print, and imports nothing that could. A person decides on the alert.
import type { Api, Model, Models } from "@earendil-works/pi-ai";
import { raise, type Problem } from "./alerts.ts";
import { currentPrint } from "./print-lifecycle.ts";
import { ownPrinters, photo } from "./printers.ts";

/** How often it looks during the first two layers, where most prints fail, and after them. */
const EARLY = Number(process.env.WATCH_EARLY_MS ?? 60_000);
const LATER = Number(process.env.WATCH_MS ?? 5 * 60_000);

export type Verdict = { problem: Problem | null; sure: boolean; why: string };
/** What a picture shows. Undefined when it couldn't be told. */
export type Look = (picture: Buffer) => Promise<Verdict | undefined>;

export const WATCHER_PROMPT = `You look at pictures from the camera inside a 3D printer while it prints, to catch a failing print early.
A print is failing when there is spaghetti (loose, tangled strands of filament instead of a part), when a part came loose from the plate or was knocked over, or when a blob of filament has built up around the nozzle.
The purge line at the edge of the plate, the printer's own parts, glare, blur and a dark picture are not problems.
Answer with JSON only: {"problem": "none" | "spaghetti" | "detached" | "blob", "sure": true | false, "why": "<one short sentence about what you see>"}`;

/** Asks the studio's model, which the person connected in Settings → Agents, about one picture. */
export function askModel(models: Pick<Models, "completeSimple">, model: () => Promise<Model<Api> | undefined>): Look {
	return async (picture) => {
		const chosen = await model();
		if (!chosen?.input.includes("image")) return undefined;
		const answer = await models.completeSimple(
			chosen,
			{
				systemPrompt: WATCHER_PROMPT,
				messages: [
					{
						role: "user",
						content: [
							{ type: "text", text: "Is this print failing?" },
							{ type: "image", data: picture.toString("base64"), mimeType: "image/jpeg" },
						],
						timestamp: Date.now(),
					},
				],
			},
			{ maxTokens: 300, signal: AbortSignal.timeout(90_000) },
		);
		const text = answer.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
		try {
			const { problem, sure, why } = JSON.parse(/\{[\s\S]*\}/.exec(text)?.[0] ?? "");
			if (!["none", "spaghetti", "detached", "blob"].includes(problem)) return undefined;
			return { problem: problem === "none" ? null : problem, sure: sure === true, why: String(why ?? "").slice(0, 200) };
		} catch {
			return undefined;
		}
	};
}

/**
 * Looks at each running print with a camera while `isOn` says so: every minute during the first two layers, then every
 * five. A problem the model is sure of raises an alert at once. One it isn't sure of is looked at again a minute later,
 * and raised when it is still there.
 */
export function watchPrints(look: Look, isOn: () => boolean): () => void {
	const plans = new Map<number, { print: number; at: number; doubt?: Problem }>();
	let isLooking = false;
	const tick = async () => {
		if (isLooking) return;
		isLooking = true;
		try {
			for (const { id, name, hasPhotos, status } of ownPrinters()) {
				const print = currentPrint(id)?.id;
				if (!hasPhotos || status?.state !== "RUNNING" || print === undefined || !isOn()) {
					plans.delete(id);
					continue;
				}
				const plan = plans.get(id);
				if (plan?.print === print && Date.now() < plan.at) continue;
				const doubt = plan?.print === print ? plan.doubt : undefined;
				plans.set(id, { print, at: Date.now() + ((status.layer ?? 0) <= 2 ? EARLY : LATER) });
				const picture = await photo(id).catch(() => undefined);
				const verdict = picture && (await look(picture).catch(() => undefined));
				if (!picture || !verdict?.problem) continue;
				if (verdict.sure || doubt === verdict.problem) raise({ printer: id, name, status, problem: verdict.problem, why: verdict.why, picture });
				else plans.set(id, { print, at: Date.now() + EARLY, doubt: verdict.problem });
			}
		} catch (error) {
			console.error("The print watcher couldn't look:", (error as Error).message);
		} finally {
			isLooking = false;
		}
	};
	const timer = setInterval(() => void tick(), Math.min(5_000, EARLY / 2));
	timer.unref();
	return () => clearInterval(timer);
}
