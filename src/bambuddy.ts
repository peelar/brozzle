import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { DATA_DIR } from "./auth.ts";

/** Where Bambuddy is and the two keys for it. */
export type BambuddyAccess = { url: string; key: string; approverKey: string };
/** Written by `npm run connect` on the studio's machine. The environment goes before it. */
export const ACCESS_FILE = join(DATA_DIR, "bambuddy.json");

function readAccess(): BambuddyAccess {
	let stored: Partial<BambuddyAccess> = {};
	try {
		stored = JSON.parse(readFileSync(ACCESS_FILE, "utf8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`${ACCESS_FILE} can't be read. Run npm run connect again.`);
	}
	const { BAMBUDDY_URL, BAMBUDDY_KEY, BAMBUDDY_APPROVER_KEY } = process.env;
	return {
		url: (BAMBUDDY_URL || stored.url || "http://127.0.0.1:8000").replace(/\/+$/, ""),
		key: BAMBUDDY_KEY || stored.key || "",
		approverKey: BAMBUDDY_APPROVER_KEY || stored.approverKey || "",
	};
}

let access = readAccess();
export const getAccess = () => access;
/** Without an argument it looks again, after `npm run connect`. */
export const useAccess = (next = readAccess()) => void (access = next);

/**
 * Without Bambuddy the studio designs, and everything that needs a printer or its library is left out. With one key for
 * both, the agent could start prints, so that counts as none.
 */
export const hasPrinter = () => access.key !== "" && access.approverKey !== "" && access.key !== access.approverKey;
/** Can start queued jobs. Used only after a person approved one, in print-job.ts; never reachable from a tool. */
export const approverKey = () => access.approverKey;

export class BambuddyError extends Error {
	readonly status: number;
	readonly detail: unknown;

	constructor(status: number, detail: unknown) {
		super(`Bambuddy answered ${status}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
		this.status = status;
		this.detail = detail;
	}
}

type Options = { method?: string; body?: unknown; key?: string; signal?: AbortSignal | undefined };

async function request(path: string, { method = "GET", body, key = access.key, signal }: Options): Promise<Response> {
	if (!key) throw new Error("No printer is set up");
	const timeout = AbortSignal.timeout(120_000);
	const response = await fetch(`${access.url}/api/v1${path}`, {
		method,
		headers: {
			"X-API-Key": key,
			...(body === undefined || body instanceof FormData ? {} : { "Content-Type": "application/json" }),
		},
		signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
		...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }),
	});
	if (response.ok) return response;
	const text = await response.text();
	let detail: unknown = text;
	try {
		detail = JSON.parse(text).detail ?? text;
	} catch {
		// Not JSON; keep the text.
	}
	throw new BambuddyError(response.status, detail);
}

export async function api<T>(path: string, options: Options = {}): Promise<T> {
	return (await (await request(path, options)).json()) as T;
}

export const download = async (path: string) => (await request(path, {})).arrayBuffer();

export type Picture = { data: Buffer; mimeType: string };

/** A picture from any Bambuddy address that answers with one. */
export async function picture(path: string, signal?: AbortSignal | undefined): Promise<Picture> {
	const response = await request(path, { signal });
	return { data: Buffer.from(await response.arrayBuffer()), mimeType: response.headers.get("content-type") ?? "image/jpeg" };
}

export async function upload(file: File): Promise<LibraryFile> {
	const body = new FormData();
	body.append("file", file, file.name);
	return api<LibraryFile>("/library/files", { method: "POST", body });
}

/** The owner of a key, with what the key may do. */
export type BambuddyUser = { is_admin: boolean; permissions: string[] };

export type LibraryFile = {
	id: number;
	filename: string;
	metadata: Record<string, unknown> | null;
	print_time_seconds?: number | null;
	filament_used_grams?: number | null;
	sliced_for_model?: string | null;
};

export type QueueItem = {
	id: number;
	status: "pending" | "printing" | "completed" | "failed" | "skipped" | "cancelled";
	manual_start: boolean;
	skip_filament_check: boolean;
	printer_id: number | null;
	printer_name?: string | null;
	created_at: string;
	library_file_id: number | null;
	archive_id: number | null;
	plate_id: number | null;
	ams_mapping: number[] | null;
	filament_overrides: unknown;
	target_model: string | null;
	scheduled_time: string | null;
	waiting_reason: string | null;
	error_message?: string | null;
	library_file_name?: string | null;
	archive_name?: string | null;
	print_time_seconds?: number | null;
	filament_used_grams?: number | null;
	filament_type?: string | null;
	layer_height?: number | null;
	bed_type?: string | null;
};

export type PrinterStatus = {
	connected?: boolean;
	state: string | null;
	progress: number | null;
	remaining_time: number | null;
	layer_num: number | null;
	total_layers: number | null;
};

export async function connectMcp(timeout?: number): Promise<Client> {
	const client = new Client({ name: "print-agent", version: "1.0.0" });
	await client.connect(
		new StreamableHTTPClientTransport(new URL(`${access.url}/mcp`), {
			requestInit: { headers: { Authorization: `Bearer ${access.key}` } },
		}),
		timeout === undefined ? {} : { timeout },
	);
	return client;
}
