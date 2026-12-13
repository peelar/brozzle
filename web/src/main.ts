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
