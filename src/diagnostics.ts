import { ConfigProvider, Effect, Layer, Logger, ManagedRuntime } from "effect";
import { FetchHttpClient } from "effect/http";
import { OtlpLogger, OtlpSerialization } from "effect/observability";

type SignIn = {
	event: "chatgpt.sign_in";
	stage: "link_ready" | "callback_accepted" | "callback_rejected" | "finished";
	attempt_id?: string;
	duration_ms?: number;
	method?: "paste" | "loopback";
	outcome?:
		| "connected"
		| "no_attempt"
		| "invalid_callback"
		| "start_failed"
		| "expired"
		| "declined"
		| "other-account"
		| "superseded"
		| "save_failed"
		| "free"
		| "failed";
};
type Mobile =
	| { event: "mobile.connectivity"; stage: "pairing" | "devices_failed" | "stream_failed"; status: number; duration_ms: number }
	| { event: "mobile.connectivity"; stage: "stream_recovered"; duration_ms: number };

const token = process.env.POSTHOG_PROJECT_TOKEN;
const region = process.env.POSTHOG_REGION;
const revision = process.env.BROZZLE_REVISION;
export const diagnosticsEnabled = !!token && /^phc_[\w-]+$/.test(token) && (region === "us" || region === "eu");
if ((token || region) && !diagnosticsEnabled) console.warn("PostHog diagnostics are off: set a project token and a region (us or eu).");

// This runtime only sees the records below. In particular, it must not inherit OTEL_RESOURCE_ATTRIBUTES or export console logs.
const runtime = diagnosticsEnabled
	? ManagedRuntime.make(
			OtlpLogger.layer({
				url: `https://${region}.i.posthog.com/i/v1/logs`,
				resource: { serviceName: "brozzle", ...(revision && /^[a-f0-9]{7,40}$/.test(revision) && { serviceVersion: revision }) },
				headers: { authorization: `Bearer ${token}` },
				mergeWithExisting: false,
				maxBatchSize: 32,
				maxQueueSize: 128,
				concurrency: 1,
				shutdownTimeout: "1 second",
			}).pipe(
				Layer.provide([
					ConfigProvider.layer(ConfigProvider.fromUnknown({})),
					FetchHttpClient.layer.pipe(
						Layer.provide(
							Layer.succeed(FetchHttpClient.Fetch, (url, init) =>
								fetch(url, {
									...init,
									redirect: "error",
									signal: AbortSignal.any([AbortSignal.timeout(5000), ...(init?.signal ? [init.signal] : [])]),
								}),
							),
						),
					),
					OtlpSerialization.layerJson,
					// The exporter error can contain request details. Keep only a fixed message locally.
					Logger.layer([Logger.make(() => console.warn("PostHog diagnostics could not be sent."))], { mergeWithExisting: false }),
				]),
			),
		)
	: undefined;

/** Only fixed stages, timings, status codes and a random sign-in attempt ID. Never pass a request or error here. */
export function diagnose({ event, ...attributes }: SignIn | Mobile) {
	runtime?.runFork(Effect.logInfo(event).pipe(Effect.annotateLogs(attributes)));
}

export const closeDiagnostics = () => runtime?.dispose();
