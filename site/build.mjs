import { cp, readFile, rm, writeFile } from "node:fs/promises";

await rm("dist", { recursive: true, force: true });
await cp("src", "dist", { recursive: true });
await cp("../web/src/buttons.css", "dist/buttons.css");
await cp("../web/src/wordmark.png", "dist/wordmark.png");
await cp("../web/public/icon.svg", "dist/icon.svg");
await cp(new URL(import.meta.resolve("@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2")), "dist/archivo.woff2");
await cp(new URL(import.meta.resolve("@fontsource/sedgwick-ave-display/files/sedgwick-ave-display-latin-400-normal.woff2")), "dist/marker.woff2");

const revision = process.env.RELEASE_SHA;
if (revision) {
	if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error("RELEASE_SHA must be a commit SHA");
	const page = await readFile("dist/welcome.html", "utf8");
	await writeFile("dist/welcome.html", page.replace("<head>", `<head>\n\t\t<meta name="revision" content="${revision}" />`));
}
