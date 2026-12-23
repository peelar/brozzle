// The version a design is on, and the buttons that go back and forward through its versions.
import { Effect } from "effect";
import { Command } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { Design, DesignVersion, GoRequest } from "../../src/api.ts";
import { backFrom, currentOf, forwardFrom } from "../../src/history.ts";
import { goLocal, isLocal } from "./store.ts";
import { Message, post, wire } from "./studio.ts";
import { IconButton } from "./ui.ts";

/** The version with this number, or else the one the design is on. */
export const versionOf = (design: Design, number?: number): DesignVersion =>
	design.versions.find((version) => version.number === number) ?? design.versions.find((version) => version.number === currentOf(design))!;

/** Presses in a row arrive in their order. */
let last: Promise<unknown> = Promise.resolve();
export const GoToVersion = Command.make("GoToVersion", { args: { request: wire<GoRequest>() } }, ({ request }) =>
	Effect.tryPromise({
		try: () => {
			const next = last.then((): Promise<unknown> => (isLocal(request.design) ? goLocal(request) : post("designs/go", request)));
			last = next.catch(() => undefined);
			return next;
		},
		catch: (error) => (error as Error).message,
	}).pipe(
		Effect.match({
			onSuccess: () => Message.SettledVersion({ error: null }),
			onFailure: (error) => Message.SettledVersion({ error }),
		}),
	),
);

/** Back and forward from the version that shows. Nothing for a design with one version. */
export const VersionSteps = <M>(h: Html.H<M>, design: Design, number: number, { onGo, disabled }: { onGo: (number: number) => M; disabled?: boolean }) => {
	const step = (icon: "undo" | "redo", word: string, to: number | undefined) =>
		IconButton(h, {
			icon,
			label: to === undefined ? word : `${word} to v${to}`,
			disabled: disabled || to === undefined,
			...(to !== undefined && { onPress: onGo(to) }),
		});
	return (
		design.versions.length > 1 &&
		h.div
			.class("version-steps")
			.attrs({ role: "group", "aria-label": "Versions" })
			.children(step("undo", "Back", backFrom(design, number)), step("redo", "Forward", forwardFrom(design, number)))
	);
};
