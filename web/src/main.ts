import { Effect, Layer } from "effect";
import { Router } from "effect/ui";
import { BrowserHost, BrowserRouter } from "effect/ui/html";
import { App } from "./app.ts";
import { AppRoute } from "./studio.ts";

BrowserHost.mount(App, Router.props(AppRoute), document.getElementById("app")!).pipe(
	Layer.provide(BrowserRouter.layer({ routes: AppRoute })),
	Layer.launch,
	Effect.runFork,
);

if (document.documentElement.dataset.workspace) {
	const sessions = new BroadcastChannel("brozzle-session");
	sessions.onmessage = () => location.reload();
	window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
}

// Switch the local library in other tabs when a cloud session changes.
if (document.documentElement.dataset.library) {
	const accounts = new BroadcastChannel("brozzle-account");
	accounts.onmessage = () => location.reload();
	window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
}
