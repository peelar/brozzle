// Disposable interpreter process. The only host functions send JSON to the workspace dispatcher.
import { Host, Runtime } from "psychoscript";

process.once("disconnect", () => process.exit());
process.once("message", async ({ code, methods, timeoutMs = 120000 }: { code: string; methods: string[]; timeoutMs?: number }) => {
	const globals: Record<string, Record<string, Host.Fn>> = {};
	let waiting = false;
	for (const method of methods) {
		const [group, name] = method.split(".");
		(globals[group] ??= {})[name] = Host.fn(
			async (args) => {
				if (waiting) throw Host.fail("Brozzle", "Await each operation before starting the next.");
				const raw = JSON.stringify(args);
				if (raw.length > 256000) throw Host.fail("Brozzle", "Arguments too large");
				waiting = true;
				const answer = await new Promise<{ value?: unknown; error?: string }>((resolve) => {
					process.once("message", resolve);
					process.send!({ method, args: JSON.parse(raw) });
				});
				waiting = false;
				if (answer.error) throw Host.fail("Brozzle", answer.error);
				return answer.value;
			},
			{ type: "async" },
		);
	}
	const runtime = Runtime.make({ globals: () => globals, limits: { timeoutMs, maxOutputBytes: 64000 } });
	const result = await runtime.execute(code);
	process.send!({ done: true, result });
});
