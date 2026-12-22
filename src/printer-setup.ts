import { hasActiveJob } from "./library.ts";
import { connectFromBrowser, ownPrinter, reach } from "./printers.ts";

export function printerSetup(refresh: () => Promise<unknown>, connect = connectFromBrowser) {
	const active = new Set<string>();
	const tries = new Map<string, number[]>();
	return async (browser: string, body: () => Promise<unknown>, action: "connect" | "test" = "connect") => {
		const refused = { error: "Sign in to your workspace to connect a printer." };
		if (!browser) return refused;
		if (active.has(browser)) return { error: "A printer check is already running." };
		const now = Date.now();
		for (const [id, times] of tries) if (times.at(-1)! <= now - 60_000) tries.delete(id);
		const recent = (tries.get(browser) ?? []).filter((time) => time > now - 60_000);
		if (recent.length >= 5) return { error: "Too many attempts. Try again in a minute." };
		tries.set(browser, [...recent, now]);
		active.add(browser);
		try {
			const input = await body();
			if (!browser) return refused;
			if (action === "test") {
				if (!input || typeof input !== "object" || !("printerId" in input) || typeof input.printerId !== "number" || !ownPrinter(input.printerId))
					return { error: "Choose a connected printer." };
				const id = input.printerId;
				if (hasActiveJob(id)) return { result: "busy" };
				return {
					result: await reach(id)
						.testControl()
						.catch(() => "unknown"),
				};
			}
			const result = await connect(input);
			if ("name" in result) void refresh().catch(() => {});
			return result;
		} catch {
			// Parser and transport errors may include the access code.
			return { error: "Couldn’t complete setup. Check the connection and try again." };
		} finally {
			active.delete(browser);
		}
	};
}
