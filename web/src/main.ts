import { sessions } from "./account-panel.ts";
import { Effect, Layer } from "effect";
import { Router } from "effect/ui";
import { BrowserHost, BrowserRouter } from "effect/ui/html";
import { App } from "./app.ts";
import { AppRoute } from "./studio.ts";
import { startTrail } from "./trail.ts";

BrowserHost.mount(App, Router.props(AppRoute), document.getElementById("app")!).pipe(
	Layer.provide(Layer.effectDiscard(startTrail)),
	Layer.provide(BrowserRouter.layer({ routes: AppRoute })),
	Layer.launch,
	Effect.runFork,
);

// A phone reaches a studio at its HTTPS address, such as the owner's computer's in Tailscale. When it can't be reached, a
// page says what to check. The same worker shows notifications, which only HTTPS gets.
if (location.protocol === "https:") void navigator.serviceWorker?.register("/sw.js").catch(() => {});

if (sessions) {
	sessions.onmessage = () => location.reload();
	window.addEventListener("pageshow", (event) => {
		if (event.persisted) location.reload();
	});
}
