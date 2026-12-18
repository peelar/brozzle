// Importing a MakerWorld model, with MakerWorld's answers made up here. The sign-in may reach its download link and nothing else.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { zipFiles } from "../src/zip.ts";

const data = (process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "makerworld-")));
const { chooseProfile, importMakerWorld, parseLink, profileSettings, SIGN_IN_NEEDED, signInStep } = await import("../src/makerworld.ts");
const { listDesigns } = await import("../src/designs.ts");
const hasCad = spawnSync(process.env.SOLIDCRAFT ?? "solidcraft-cli", ["--version"]).status === 0;

const made = (product: string, nozzle = 0.4) => ({ modelInfo: { compatibility: { devProductName: product, nozzleDiameter: nozzle } } });
const model = {
	id: 1400373,
	title: "Seed starter",
	license: "Standard Digital File License",
	defaultInstanceId: 1,
	designCreator: { name: "Meyui", handle: "Meyui" },
	instances: [
		{ id: 1, profileId: 101, title: "X1C default", isDefault: true, downloadCount: 900, extention: made("X1 Carbon") },
		{ id: 2, profileId: 102, title: "P1S quiet", downloadCount: 5, extention: made("P1S") },
		{ id: 3, profileId: 103, title: "P1S popular", downloadCount: 50, extention: made("P1S") },
	],
};

/** What Bambu Studio puts into a project: the meshes in 3D/Objects, the settings in Metadata. */
function project() {
	const cube = (size: number) => {
		const corners = Array.from({ length: 8 }, (_, n) => `<vertex x="${n & 1 ? size : 0}" y="${n & 2 ? size : 0}" z="${n & 4 ? size : 0}"/>`);
		const faces = [
			[0, 2, 3, 1],
			[4, 5, 7, 6],
			[0, 1, 5, 4],
			[2, 6, 7, 3],
			[0, 4, 6, 2],
			[1, 3, 7, 5],
		].flatMap(([a, b, c, d]) => [`<triangle v1="${a}" v2="${b}" v3="${c}"/>`, `<triangle v1="${a}" v2="${c}" v3="${d}"/>`]);
		return `<mesh><vertices>${corners.join("")}</vertices><triangles>${faces.join("")}</triangles></mesh>`;
	};
	const ns = 'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06"';
	return zipFiles({
		"[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`,
		"_rels/.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`,
		"3D/Objects/object_1.model": `<model unit="millimeter" ${ns}><resources><object id="1" type="model">${cube(20)}</object></resources><build/></model>`,
		"3D/3dmodel.model": `<model unit="millimeter" ${ns} requiredextensions="p"><resources><object id="2" type="model"><components><component p:path="/3D/Objects/object_1.model" objectid="1"/></components></object></resources><build><item objectid="2" transform="1 0 0 0 1 0 0 0 1 100 100 0"/></build></model>`,
		"Metadata/project_settings.config": JSON.stringify({
			layer_height: "0.16",
			sparse_infill_density: "25%",
			enable_support: "1",
			filament_type: ["PETG"],
			machine_start_gcode: "G28",
		}),
	});
}

describe("a MakerWorld model", () => {
	it("is found by any address of its page", () => {
		assert.deepEqual(parseLink("https://makerworld.com/de/models/1400373-seed-starter?from=search#profileId-2"), { design: 1400373, instance: 2 });
		assert.deepEqual(parseLink("makerworld.com/en/models/1400373"), { design: 1400373, instance: null });
		assert.throws(() => parseLink("https://makerworld.com.example.org/models/1"), /isn't a MakerWorld link/);
	});

	it("comes with the creator's profile for the user's printer, else with only its shape, and asks when profiles differ", () => {
		const pick = (printers: string[], named: number | null = null) => {
			const picked = chooseProfile(model, named, printers);
			return "choose" in picked ? picked.choose.map(({ title }) => title) : [picked.instance.title, picked.fits];
		};
		assert.deepEqual(pick(["Bambu Lab X1 Carbon 0.4 nozzle"]), ["X1C default", true]);
		assert.deepEqual(pick(["Bambu Lab P1S 0.6 nozzle"]), ["X1C default", false]);
		assert.deepEqual(pick([]), ["X1C default", false]);
		// Another profile may hold another part, so the person chooses: the ones for their printer, most downloaded first, or the default's shape.
		assert.deepEqual(pick(["Bambu Lab P1S 0.4 nozzle"]), ["P1S popular", "P1S quiet", "X1C default"]);
		// The profile in the link wins, by its instance or profile id, but its settings only count for the printer they were made for.
		assert.deepEqual(pick(["Bambu Lab P1S 0.4 nozzle"], 1), ["X1C default", false]);
		assert.deepEqual(pick(["Bambu Lab P1S 0.4 nozzle"], 102), ["P1S quiet", true]);
	});

	it("keeps only the print settings the studio's slicing takes", () => {
		const settings = profileSettings(project());
		assert.equal(settings.layer_height, "0.16");
		assert.equal(settings.sparse_infill_density, "25%");
		assert.equal(settings.enable_support, "1");
		assert.equal(settings.machine_start_gcode, undefined);
		assert.equal(settings.filament_type, undefined);
	});

	it(
		"downloads only with the MakerWorld sign-in, which goes to the download link and nowhere else",
		{ skip: !hasCad && "solidcraft-cli is not installed" },
		async () => {
			const calls: { url: string; auth: string | null; body?: string }[] = [];
			let link = "https://makerworld.bblmw.com/makerworld/model/x/1/instance/model.3mf?exp=1&key=signed";
			globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
				const url = String(input);
				const headers = new Headers(init?.headers);
				calls.push({ url, auth: headers.get("authorization"), ...(typeof init?.body === "string" && { body: init.body }) });
				const answer = (status: number, body: object) => Response.json(body, { status });
				if (url.endsWith("/design-service/design/1400373")) return answer(200, model);
				if (url.includes("/user-service/user/login"))
					return JSON.parse(init!.body as string).code === "123456"
						? answer(200, { accessToken: "token-from-bambu" })
						: answer(200, { loginType: "verifyCode" });
				if (/\/design-service\/instance\/\d+\/f3mf/.test(url))
					return headers.get("authorization") === "Bearer token-from-bambu"
						? answer(200, { url: link, name: "x.3mf" })
						: answer(403, { error: "Please log in to download models." });
				if (url === link) return new Response(new Uint8Array(project()));
				throw new Error(`Unexpected request to ${url}`);
			}) as typeof fetch;

			await assert.rejects(importMakerWorld("https://makerworld.com/en/models/1400373", "Brozzle"), {
				message: `Found “Seed starter” by Meyui. ${SIGN_IN_NEEDED}`,
			});
			assert.ok(!calls.some(({ url }) => url.includes("/f3mf")), "it asks for a file only when signed in");

			assert.deepEqual(await signInStep("browser", { account: "maker@example.com", password: "secret password" }), { done: false, code: "email" });
			assert.deepEqual(await signInStep("browser", { code: "123456" }), { done: true, account: "maker@example.com" });
			const stored = join(data, "makerworld.json");
			assert.equal(statSync(stored).mode & 0o777, 0o600);
			assert.ok(!readFileSync(stored, "utf8").includes("secret password"));

			const imported = await importMakerWorld("https://makerworld.com/en/models/1400373-seed-starter", "Brozzle");
			assert.ok(!("choose" in imported));
			const first = imported;
			assert.deepEqual(first.size_mm, [20, 20, 20]);
			assert.equal(first.credit.creator, "Meyui");
			assert.equal(first.credit.license, "Standard Digital File License");
			assert.equal(first.credit.url, "https://makerworld.com/models/1400373#profileId-1");
			assert.equal(first.credit.profile, null, "no printer here, so only the shape");
			const [design] = await listDesigns();
			assert.equal(design!.versions[0]!.credit?.creator, "Meyui");
			const signed = calls.filter(({ auth }) => auth);
			assert.deepEqual(
				signed.map(({ url }) => url),
				["https://api.bambulab.com/v1/design-service/instance/1/f3mf?type=download"],
			);

			const again = await importMakerWorld("https://makerworld.com/de/models/1400373", "Brozzle");
			assert.ok(!("choose" in again) && again.design_id === first.design_id);
			assert.equal((await listDesigns())[0]!.versions.length, 1, "a second import isn't a second version");

			link = "https://files.example.org/model.3mf";
			await assert.rejects(importMakerWorld("https://makerworld.com/en/models/1400373#profileId-2", "Brozzle"), /doesn't trust/);
		},
	);
});
