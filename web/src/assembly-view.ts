import { Effect, Schema } from "effect";
import { Mount } from "effect/ui";
import type { PurchasedPart } from "../../src/api.ts";
import type { checkAssembly } from "../../src/assembly.ts";
import { wire } from "./studio.ts";

// Only the viewer gets the references. The stored STL and the slicer never receive a merged mesh.
export const Assembly = Mount.make("Assembly", { args: { stl: Schema.String, parts: wire<PurchasedPart[]>() } },
	(root: HTMLElement, { stl, parts }) => Effect.gen(function* () {
		const scene = root.querySelector<HTMLElement>(".project-scene")!;
		const report = root.querySelector<HTMLElement>(".project-report")!;
		const failed = () => { report.textContent = "Assembly checks incomplete. Reload to try again."; };
		const controller = new AbortController();
		let worker: Worker | undefined;
		let close: (() => void) | undefined;
		yield* Effect.addFinalizer(() => Effect.sync(() => {
			controller.abort();
			worker?.terminate();
			close?.();
		}));
		report.textContent = "Checking the saved mesh…";
		yield* Effect.tryPromise(async () => {
			const response = await fetch(stl, { signal: controller.signal });
			if (!response.ok) throw new Error();
			const bytes = new Uint8Array(await response.arrayBuffer());
			const { assemblyViewer } = await import("./reference.ts");
			if (controller.signal.aborted) return;
			try { close = assemblyViewer(scene, bytes, parts); }
			catch { scene.textContent = "3D preview unavailable in this browser."; }
			worker = new Worker(new URL("./assembly.worker.ts", import.meta.url), { type: "module" });
			worker.onerror = failed;
			worker.onmessage = ({ data }: MessageEvent<ReturnType<typeof checkAssembly>>) => {
				report.replaceChildren();
				for (const { part, status, detail } of data) {
					const row = document.createElement("div");
					row.className = "finding";
					const heading = document.createElement("div");
					const name = document.createElement("strong");
					name.textContent = parts.find(p => p.id === part)?.name ?? "Part";
					const badge = document.createElement("span");
					badge.className = "check-label check-" + status;
					badge.textContent = { pass: "Passed", warning: "Review", unknown: "Incomplete" }[status];
					const description = document.createElement("p");
					description.textContent = detail;
					heading.append(name, badge);
					row.append(heading, description);
					report.append(row);
				}
				worker?.terminate();
			};
			worker.postMessage({ stl: bytes, parts });
		}).pipe(Effect.catch(() => Effect.sync(failed)));
		return yield* Effect.never;
	}),
);
