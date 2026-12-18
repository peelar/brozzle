// Clock times as the person reads them: in the time zone of the browser they chat from, which the app sends with each
// message, and in the studio's own zone only when none came, such as from an MCP client.

/** A time zone the runtime knows, such as `Europe/Warsaw`, or undefined. */
export function zoneOf(value: unknown): string | undefined {
	if (typeof value !== "string" || !value || value.length > 64) return undefined;
	try {
		return new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions().timeZone;
	} catch {
		return undefined;
	}
}

/** The zone clock times are in: the given one, or the studio's. */
export const zoneName = (zone?: string) => zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Minutes from now until a clock in that zone next shows this time, such as `18:30`. */
export function minutesUntil(clock: string, zone?: string, now = new Date()): number {
	const [, hours, minutes] = /^(\d{1,2}):(\d{2})$/.exec(clock.trim()) ?? [];
	if (!hours || Number(hours) > 23 || Number(minutes) > 59) throw new Error(`Give the time as HH:MM, such as 18:30, not ${JSON.stringify(clock)}`);
	const parts = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23" }).formatToParts(
		now,
	);
	const part = (type: string) => Number(parts.find((one) => one.type === type)?.value);
	const ahead = Number(hours) * 60 + Number(minutes) - (part("hour") * 60 + part("minute") + part("second") / 60);
	return Math.round(ahead > 0 ? ahead : ahead + 24 * 60);
}

/** The clock in that zone so many minutes from now, such as `18:30`. */
export const clockIn = (minutes: number, zone?: string) =>
	new Date(Date.now() + minutes * 60_000).toLocaleTimeString("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
