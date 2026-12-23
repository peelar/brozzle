import { Component, Mount } from "effect/ui";
import { Toaster, type ToastItem } from "effect/ui/kit";
import { Effect, Schema, Stream } from "effect";

let posts = 0;

/**
 * A request to show a toast. The kit puts one with the id of a toast that still shows into that toast's element, so
 * each request is numbered for its countdown to start again.
 */
export const post = <const T extends { id: string }>(toast: T) => ({ _tag: "RequestedAdd", toast: { ...toast, post: ++posts } }) as const;

/** Each toast keeps its remaining reading time. A tap may expand the kit's stack, but it doesn't pin it open. */
const ExpireToast = Mount.make(
	"ExpireToast",
	{ args: { id: Schema.String, timeout: Schema.Number, post: Schema.Number } },
	(node: HTMLDivElement, { id, timeout }, changes) => {
		let renew = () => {};
		const expired = Effect.callback<void>((resume) => {
			const viewport = node.parentElement!;
			const doc = node.ownerDocument;
			const win = doc.defaultView!;
			const controller = new AbortController();
			const options = { signal: controller.signal };
			let hovered = win.matchMedia("(any-hover: hover)").matches && viewport.matches(":hover");
			let pressed = false;
			let keyboard = true;
			let remaining = timeout;
			let since = 0;
			let timer: number | undefined;
			const pause = () => {
				win.clearTimeout(timer);
				timer = undefined;
			};
			const stop = () => {
				controller.abort();
				pause();
			};
			const sync = () => {
				if (controller.signal.aborted) return;
				const focused = keyboard && viewport.matches(":is(:focus-visible, :has(:focus-visible))");
				if (hovered || pressed || focused || doc.hidden || !doc.hasFocus()) {
					if (timer === undefined) return;
					pause();
					remaining = Math.max(0, remaining - (win.performance.now() - since));
				} else if (timer === undefined) {
					since = win.performance.now();
					timer = win.setTimeout(() => {
						stop();
						resume(Effect.void);
					}, remaining);
				}
			};
			renew = () => {
				pause();
				remaining = timeout;
				sync();
			};
			viewport.addEventListener(
				"pointerenter",
				(event) => {
					if (event.pointerType === "touch") return;
					hovered = true;
					sync();
				},
				options,
			);
			viewport.addEventListener(
				"pointerleave",
				(event) => {
					if (event.pointerType === "touch") return;
					hovered = false;
					sync();
				},
				options,
			);
			// A press can lift outside the stack. A tap's focus transfer shouldn't count as keyboard focus.
			doc.addEventListener(
				"pointerdown",
				(event) => {
					keyboard = false;
					if (event.pointerType === "touch") hovered = false;
					pressed = event.composedPath().includes(viewport);
					sync();
				},
				{ ...options, capture: true },
			);
			const released = () => {
				pressed = false;
				sync();
			};
			doc.addEventListener("pointerup", released, { ...options, capture: true });
			doc.addEventListener("pointercancel", released, { ...options, capture: true });
			doc.addEventListener(
				"keydown",
				() => {
					keyboard = true;
					queueMicrotask(sync);
				},
				options,
			);
			for (const event of ["focusin", "focusout"] as const) viewport.addEventListener(event, () => queueMicrotask(sync), options);
			win.addEventListener("focus", sync, options);
			win.addEventListener("blur", released, options);
			doc.addEventListener("visibilitychange", sync, options);
			sync();
			return Effect.sync(stop);
		}).pipe(Effect.flatMap(() => Toaster.use((toaster) => toaster.close(id))));
		// The args change only when the toast is posted again.
		const renewed = Stream.runForEach(changes, () => Effect.sync(() => renew())).pipe(Effect.andThen(Effect.never));
		return Effect.raceFirst(expired, renewed).pipe(Effect.as(Component.noop));
	},
);

/** Closes a toast once it had its reading time. */
export const expire = (toast: ToastItem) =>
	ExpireToast({
		id: toast.id,
		timeout: toast.type === "archived" ? 8000 : toast.type === "error" || toast.id === "paired" ? 10_000 : 5000,
		// What `post` added. The kit passes it through, though its types don't know it.
		post: (toast as ToastItem & { post?: number }).post ?? 0,
	});
