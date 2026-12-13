// Runs against a real Bambuddy that has a printer which does not exist, so nothing can print:
//   TEST_BAMBUDDY_URL=http://127.0.0.1:8100 TEST_FILE_ID=<sliced library file> TEST_PRINTER_ID=1 npm test
import assert from "node:assert/strict";
import { type ChildProcess, fork } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";

const BAMBUDDY = process.env.TEST_BAMBUDDY_URL;

describe("a print needs one approval and starts once", { skip: !BAMBUDDY && "TEST_BAMBUDDY_URL is not set" }, () => {
	let studio: ChildProcess;
	let data: string;
	let starts: number;
	/** Called after Bambuddy has started the job and before the studio hears about it. */
	let onStarted: (() => void) | undefined;

	const proxy = createServer(async (request, response) => {
		const chunks = [];
		for await (const chunk of request) chunks.push(chunk);
		const { host: _host, connection: _connection, ...headers } = request.headers;
		const answer = await fetch(`${BAMBUDDY}${request.url}`, {
			method: request.method!,
			headers: headers as HeadersInit,
			...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
		});
		const body = Buffer.from(await answer.arrayBuffer());
		if (/\/queue\/\d+\/start/.test(request.url!) && answer.ok) {
			starts++;
			if (onStarted) {
				onStarted();
				return request.socket.destroy();
			}
		}
		response.writeHead(answer.status, { "Content-Type": answer.headers.get("content-type") ?? "" }).end(body);
	});

	async function open(env: Record<string, string> = {}): Promise<void> {
		studio = fork(new URL("studio.ts", import.meta.url), {
			env: { ...process.env, DATA_DIR: data, BAMBUDDY_URL: `http://127.0.0.1:${(proxy.address() as { port: number }).port}`, POLL_MS: "200", ...env },
		});
		await new Promise<void>((resolve, reject) => {
			studio.once("message", () => resolve());
			studio.once("exit", (code) => reject(new Error(`The studio exited with ${code}`)));
		});
	}
	async function kill(): Promise<void> {
		const gone = new Promise((resolve) => studio.once("exit", resolve));
		studio.kill("SIGKILL");
		await gone;
	}
	let calls = 0;
	function ask<T>(name: string, args: object = {}): Promise<T> {
		const id = ++calls;
		return new Promise((resolve) => {
			const listen = (message: { id: number; result: T }) => {
				if (message.id !== id) return;
				studio.off("message", listen);
				resolve(message.result);
			};
			studio.on("message", listen);
			studio.send({ id, name, args });
		});
	}
	async function until<T>(what: string, read: () => Promise<T | undefined | false>): Promise<T> {
		for (let n = 0; n < 100; n++) {
			const value = await read();
			if (value) return value;
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		throw new Error(`Timed out waiting until ${what}`);
	}
	async function bambuddy(path: string, method = "GET", body?: object, key = process.env.BAMBUDDY_KEY!) {
		const response = await fetch(`${BAMBUDDY}/api/v1${path}`, {
			method,
			headers: { "X-API-Key": key, "Content-Type": "application/json" },
			...(body ? { body: JSON.stringify(body) } : {}),
		});
		return { status: response.status, body: (await response.json().catch(() => null)) as any };
	}
	async function queue(extra: object = {}): Promise<number> {
		const { body } = await bambuddy("/queue/", "POST", {
			library_file_id: Number(process.env.TEST_FILE_ID),
			printer_id: Number(process.env.TEST_PRINTER_ID),
			skip_filament_check: true,
			...extra,
		});
		return body.id;
	}
	const held = async (item: number): Promise<boolean> => (await bambuddy(`/queue/${item}`)).body.manual_start;
	const card = async (item: number) => {
		const prints = await ask<Record<string, { queueItemId: number; status: string; note: string }>>("prints");
		const [job, print] = Object.entries(prints).findLast(([, { queueItemId }]) => queueItemId === item) ?? [];
		return { job: job!, ...print! };
	};
	const request = async (item: number) => {
		assert.equal(await ask("say", { text: `print ${item}` }), "done");
		return (await card(item)).job;
	};
	const status = (item: number, wanted: string) => until(`the print is ${wanted}`, async () => (await card(item)).status === wanted);

	before(() => new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve)));
	after(() => proxy.close());
	beforeEach(async () => {
		data = mkdtempSync(join(tmpdir(), "studio-"));
		starts = 0;
		onStarted = undefined;
		await open();
	});
	afterEach(async () => {
		if (studio.exitCode === null && studio.signalCode === null) await kill();
		for (const { id } of (await bambuddy("/queue/")).body) await bambuddy(`/queue/${id}`, "DELETE");
	});

	it("Bambuddy refuses the agent's key to start a job", async () => {
		const item = await queue({ manual_start: false });
		assert.equal(await held(item), true);
		assert.equal((await bambuddy(`/queue/${item}/start`, "POST")).status, 403);
		assert.equal((await bambuddy(`/queue/${item}`, "PATCH", { manual_start: false })).status, 403);
		assert.equal(await held(item), true);
	});

	it("waits for the approval, also across a crash", async () => {
		const item = await queue();
		const job = await request(item);
		await kill();
		await open();
		assert.equal((await card(item)).status, "awaiting_approval");
		assert.equal(await held(item), true);
		await ask("decide", { job, allow: true });
		await status(item, "waiting");
		assert.equal(await held(item), false);
		assert.equal(starts, 1);
	});

	it("starts once when it crashes right after Bambuddy started the job", async () => {
		const item = await queue();
		const job = await request(item);
		const crashed = new Promise((resolve) => (onStarted = () => resolve(kill())));
		await ask("decide", { job, allow: true });
		await crashed;
		onStarted = undefined;
		await open();
		await status(item, "waiting");
		assert.equal(starts, 1);
	});

	it("starts once when Bambuddy's answer is lost", async () => {
		const item = await queue();
		const job = await request(item);
		onStarted = () => {};
		await ask("decide", { job, allow: true });
		await status(item, "waiting");
		assert.equal(starts, 1);
	});

	it("starts once when it is killed at any moment after the approval", async () => {
		for (const delay of [0, 5, 10, 20, 40, 80, 160]) {
			starts = 0;
			const item = await queue();
			const job = await request(item);
			await ask("decide", { job, allow: true });
			await new Promise((resolve) => setTimeout(resolve, delay));
			await kill();
			await open();
			await status(item, "waiting");
			assert.equal(starts, 1, `killed after ${delay} ms`);
		}
	});

	it("takes only the first of two answers", async () => {
		const item = await queue();
		const job = await request(item);
		const answers = await Promise.all([ask("decide", { job, allow: true }), ask("decide", { job, allow: true }), ask("decide", { job, allow: false })]);
		assert.equal(answers.filter((answer) => (answer as any).kind === "delivered" || answer === "delivered").length, 1, JSON.stringify(answers));
		await status(item, "waiting");
		assert.equal(starts, 1);
	});

	it("shows one card for a job that is put up twice", async () => {
		const item = await queue();
		const job = await request(item);
		assert.equal(await request(item), job);
	});

	it("leaves a declined job in the queue and tells the agent", async () => {
		const item = await queue();
		await ask("decide", { job: await request(item), allow: false });
		await status(item, "done");
		assert.equal(await held(item), true);
		assert.equal(starts, 0);
		assert.match((await ask<string[]>("events")).join(), /declined/);
	});

	it("does not start a job that changed after the card was shown", async () => {
		const item = await queue();
		const job = await request(item);
		assert.equal((await bambuddy(`/queue/${item}`, "PATCH", { plate_id: 2 })).status, 200);
		await ask("decide", { job, allow: true });
		await status(item, "done");
		assert.equal(starts, 0);
	});

	it("holds a job again that could not start in time", async () => {
		await kill();
		await open({ APPROVAL_VALID_MS: "1500" });
		const item = await queue();
		await ask("decide", { job: await request(item), allow: true });
		await status(item, "waiting");
		await status(item, "done");
		assert.equal(await held(item), true);
	});
});
