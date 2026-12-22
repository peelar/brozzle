import { createInterface } from "node:readline";

const url = URL.parse(process.env.BROZZLE_MCP_URL ?? "");
const key = process.env.BROZZLE_MCP_TOKEN?.trim();
if (
	!url ||
	url.protocol !== "http:" ||
	!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
	url.pathname !== "/mcp" ||
	url.username ||
	url.password ||
	url.search ||
	url.hash ||
	!key
) {
	console.error("Enter the local HTTP URL ending in /mcp and a key from Brozzle → Settings → MCP.");
	process.exit(1);
}

// Brozzle is stateless and returns one JSON response per request. Preserve its
// initialization instructions, tool permissions and content blocks unchanged.
const pending = new Map();
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("close", () => {
	for (const controller of pending.values()) controller.abort();
});
input.on("line", async (line) => {
	let message;
	try {
		message = JSON.parse(line);
	} catch {
		process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON" } }) + "\n");
		return;
	}
	if (message?.method === "notifications/cancelled") pending.get(message.params?.requestId)?.abort();
	const id = message?.id;
	if (id === undefined) return;
	const controller = new AbortController();
	pending.set(id, controller);
	let error = "Cannot reach Brozzle. Open your studio and check its local MCP URL.";
	try {
		const response = await fetch(url, {
			method: "POST",
			redirect: "error",
			headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
			body: line,
			signal: AbortSignal.any([controller.signal, AbortSignal.timeout(150000)]),
		});
		if (response.ok) {
			const reply = await response.json();
			if (reply?.jsonrpc === "2.0" && reply.id === id) {
				process.stdout.write(JSON.stringify(reply) + "\n");
				return;
			}
		} else if (response.status === 401 || response.status === 403) {
			error = "Brozzle refused access. Check the extension key in Settings → MCP.";
		}
	} catch {
		if (controller.signal.aborted) return;
	} finally {
		pending.delete(id);
	}
	process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message: error } }) + "\n");
});
