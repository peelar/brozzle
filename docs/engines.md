# Engines

## CAD

A studio with a server rebuilds designs with the native `solidcraft-cli`. A page without one needs a CAD engine in the browser. SolidCraft's web build has one, but with its whole editor around it, so `cad/` builds the same SolidCraft 0.63.0 code without a window.

Measured on an Apple silicon Mac against a local server, changing one parameter of a wall plate and exporting an STL:

| | Download | Ready, Chromium | Ready, WebKit | Change, median / p95 |
|---|---|---|---|---|
| SolidCraft's editor | 86 MB | 1.6 to 2.5 s | about 12 s | |
| `cad/` | 34 MB | 0.27 s | 0.79 s | Chromium 111 / 136 ms, WebKit 91 / 125 ms |
| Native, through the server | | | | about 146 ms |

So:

- With a server, changes go to the native program. The browser downloads no CAD engine.
- Without one, the page loads `cad/`.
- SolidCraft's editor loads only when someone opens a design in it.

The engine isn't in the Docker image, because its first build takes about 15 minutes and a studio with a server doesn't use it. `wasm-opt -Oz` didn't finish within 30 minutes, so the build leaves it out.

## Slicer

The slicer is the single-threaded build of Bambu Studio's engine from gantry3d. The threaded one needs `SharedArrayBuffer`, and so HTTPS and headers that a static host may not send. A small part takes 0.1 to 0.3 s in Node.

What the browser slices is an estimate with layers and G-code to download. What gets printed is sliced on the server, with the same engine in a process of its own, or by Bambuddy when the studio prints through it. A print starts only when a person approves it on its card.

## Third-party engines and licenses

`npm run engines` downloads the engines and checks each file against [`src/engines.json`](../src/engines.json). They aren't part of this repository.

- [Cohere Transcribe 2](https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf), Q8_0, Apache-2.0, with [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp/tree/v0.6.0), MIT. The studio server and Mac app download this model separately.
- [Whisper Base](https://github.com/openai/whisper), multilingual Q5_1 from [whisper.cpp](https://huggingface.co/ggerganov/whisper.cpp), with [whisper.node](https://github.com/mybigday/whisper.node) in a browser worker, MIT
- [SolidCraft](https://github.com/tangency-labs/solidcraft) 0.63.0, MIT or Apache-2.0
- [gantry3d/slicer-engine-wasm](https://github.com/gantry3d/slicer-engine-wasm) 0.2.0, the Bambu Studio slicing engine, AGPL-3.0. It runs unmodified, in its own worker in the browser and its own process on the server, and each local print preview links to its source.

brozzle itself is under the [MIT license](../LICENSE).
