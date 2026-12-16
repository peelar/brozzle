// Runs against a real Bambuddy whose printer does not exist, so nothing can print. test/bambuddy.ts prepares one.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { createStudio, until } from "./driver.ts";

const BAMBUDDY = process.env.TEST_BAMBUDDY_URL;

describe("a print needs one approval and starts once", { skip: !BAMBUDDY && "TEST_BAMBUDDY_URL is not set" }, () => {
	let studio: ReturnType<typeof createStudio>;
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

	const open = (env: Record<string, string> = {}) => studio.open({ BAMBUDDY_URL: `http://127.0.0.1:${(proxy.address() as { port: number }).port}`, ...env });
	const kill = () => studio.kill();
	const ask = <T>(name: string, args?: object): Promise<T> => studio.ask<T>(name, args);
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
		studio = createStudio();
		starts = 0;
		onStarted = undefined;
		await open();
	});
	afterEach(async () => {
		await kill();
		for (const { id } of (await bambuddy("/queue/")).body) await bambuddy(`/queue/${id}`, "DELETE");
	});

	it("Bambuddy refuses the agent's key to start a job", async () => {
		const item = await queue({ manual_start: false });
		assert.equal(await held(item), true);
		assert.equal((await bambuddy(`/queue/${item}/start`, "POST")).status, 403);
		assert.equal((await bambuddy(`/queue/${item}`, "PATCH", { manual_start: false })).status, 403);
		assert.equal(await held(item), true);
	});

	it("the queue reopens a held review after a restart without releasing it", async () => {
		const queueItemId = await queue();
		const review = () => ask<{ url: string }>("review", { queueItemId });
		const result = await review();
		assert.match(result.url, /^\/prints\/[a-f0-9-]{36}$/);
		await kill();
		await open();
		assert.deepEqual(await review(), result);
		assert.equal((await card(queueItemId)).status, "awaiting_approval");
		assert.equal(await held(queueItemId), true);
		assert.equal(starts, 0);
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

	it("shows one card for a job that is put up in two chats", async () => {
		const item = await queue();
		const job = await request(item);
		await ask("say", { chat: "second", text: `print ${item}` });
		const prints = await ask<Record<string, { chat: string }>>("prints");
		assert.deepEqual(Object.keys(prints), [job]);
		assert.equal(prints[job]!.chat, await ask("chat"));
		await ask("decide", { job, allow: true });
		await status(item, "waiting");
		assert.equal(starts, 1);
	});

	it("tells only the chat that asked how a job ended", async () => {
		const [item, other] = [await queue(), await queue()];
		await request(item);
		await ask("say", { chat: "second", text: `print ${other}` });
		await ask("decide", { job: (await card(other)).job, allow: false });
		await status(other, "done");
		assert.equal((await card(item)).status, "awaiting_approval");
		assert.match((await ask<string[]>("events", { chat: "second" })).join(), /declined/);
		assert.deepEqual(await ask("events"), []);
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

	it("requires a fresh approval after reconnecting to a different Bambuddy address", async () => {
		const item = await queue();
		const job = await request(item);
		await kill();
		// The same queue served directly instead of through the proxy has identical IDs and job details.
		await open({ BAMBUDDY_URL: BAMBUDDY! });
		await ask("decide", { job, allow: true });
		await status(item, "done");
		assert.equal((await card(item)).note, "Connection changed");
		assert.equal(await held(item), true);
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
