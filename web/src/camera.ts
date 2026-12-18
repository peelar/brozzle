// A printer's camera, live: the next still about a second after the last one, only while the picture is on the screen.
// Scrolled away, behind another tab or with the phone locked, it asks the studio for nothing.
import { Effect, Schema } from "effect";
import { Mount } from "effect/ui";
import type { Html } from "effect/ui/html";

const EVERY = 1000;
/** A camera that sent nothing is asked again less often. */
const AFTER_FAILURE = 5000;

const Follow = Mount.make("LiveCamera", { args: { src: Schema.String } }, (image: HTMLImageElement, { src }) =>
	Effect.acquireRelease(
		Effect.sync(() => {
			let isInView = false;
			let isLoading = false;
			let started = 0;
			let timer: ReturnType<typeof setTimeout> | undefined;
			const next = () => {
				clearTimeout(timer);
				if (isLoading || !isInView || document.hidden) return;
				isLoading = true;
				started = Date.now();
				image.src = `${src}?at=${started}`;
			};
			const settle = (failed: boolean) => () => {
				isLoading = false;
				image.closest("figure")?.toggleAttribute("data-failed", failed);
				timer = setTimeout(next, Math.max(0, (failed ? AFTER_FAILURE : EVERY) - (Date.now() - started)));
			};
			const loaded = settle(false);
			const failed = settle(true);
			const observer = new IntersectionObserver(([entry]) => {
				isInView = !!entry?.isIntersecting;
				next();
			});
			image.addEventListener("load", loaded);
			image.addEventListener("error", failed);
			document.addEventListener("visibilitychange", next);
			observer.observe(image);
			return () => {
				clearTimeout(timer);
				observer.disconnect();
				image.removeEventListener("load", loaded);
				image.removeEventListener("error", failed);
				document.removeEventListener("visibilitychange", next);
			};
		}),
		(stop) => Effect.sync(stop),
	).pipe(Effect.andThen(Effect.never)),
);

/** What the camera of `printer` sees now, with `caption` under it. */
export const LiveCamera = <M>(h: Html.H<M>, src: string, printer: string, caption: string) =>
	h.figure
		.key(src)
		.class("live-camera")
		.children(
			h.img.attrs({ alt: `What the camera of ${printer} sees now` }).onMount(Follow({ src })),
			h.figcaption(h.span.class("live-dot").attr("aria-hidden", "true"), caption, h.span.class("live-failed").children(" · The camera doesn't answer")),
		);
