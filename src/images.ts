import { readFile } from "node:fs/promises";
import { createFitImagesExtension } from "@earendil-works/pi-durable/images/fit";
import { createPiImages } from "@earendil-works/pi-durable/images/pi-images";
import { COMPILED } from "./runtime.ts";

// A compiled studio can't look in node_modules. The compile script packs this file next to the code instead.
const wasm = new URL(COMPILED ? "./pi-images.wasm" : import.meta.resolve("@earendil-works/pi-images/pi-images.wasm"), import.meta.url);

export const images = createPiImages(await WebAssembly.compile(await readFile(wasm)));
export const fitImages = createFitImagesExtension(images);
