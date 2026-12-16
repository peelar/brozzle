import { readFile, stat } from "node:fs/promises";
import { parentPort, workerData } from "node:worker_threads";
import type { PurchasedPart } from "./api.ts";
import { checkAssembly } from "./assembly.ts";

// The workspace supplies the path of a pinned STL. Nothing is written back to it.
const { file, parts }: { file: string; parts: PurchasedPart[] } = workerData;
if ((await stat(file)).size > 100 * 1024 * 1024) throw new Error("Mesh too large");
parentPort!.postMessage(checkAssembly(await readFile(file), parts));
