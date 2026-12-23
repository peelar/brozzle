# Engines

## CAD

A studio with a server rebuilds designs with the native `solidcraft-cli`. A page without one needs a CAD engine in the browser. SolidCraft's web build has one, but with its whole editor around it, so `cad/` builds the same SolidCraft 0.63.0 code without a window.

SolidCraft's editor is more than twice the download of `cad/` and takes several times longer to be ready. So:

- With a server, changes go to the native program. The browser downloads no CAD engine.
- Without one, the page loads `cad/`.
- SolidCraft's editor loads only when someone opens a design in it.

The engine isn't in the Docker image, because its first build takes about a quarter of an hour and a studio with a server doesn't use it.

## Slicer

The slicer is the single-threaded build of Bambu Studio's engine from gantry3d. The threaded one needs `SharedArrayBuffer`, and so HTTPS and headers that a static host may not send.

What the browser slices is an estimate with layers and G-code to download. What gets printed is sliced on the server, with the same engine in a process of its own. A print starts only when a person approves it on its card.

## Third-party engines and licenses

`bun run engines` downloads the engines and checks each file against [`src/engines.json`](../src/engines.json). They aren't part of this repository.

- [Cohere Transcribe 2](https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf), Q4_K_M on the studio server and Q8_0 in the Mac app, Apache-2.0, with [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp/tree/v0.6.0), MIT. The studio server and Mac app download this model separately.
- [Cohere Transcribe 2 Nano](https://huggingface.co/rjwittams/cohere-transcribe-2-nano-onnx-q4), 4-bit ONNX, for devices that transcribe themselves, Apache-2.0. The studio downloads it when a device asks. It runs on [ONNX Runtime Web](https://github.com/microsoft/onnxruntime), MIT, with code from [Earshot](https://github.com/rjwittams/earshot) in [`web/src/nano`](../web/src/nano), [Apache-2.0](../web/src/nano/LICENSE), changed for Brozzle
- [Whisper Base](https://github.com/openai/whisper), multilingual Q5_1 from [whisper.cpp](https://huggingface.co/ggerganov/whisper.cpp), with [whisper.node](https://github.com/mybigday/whisper.node) in a browser worker, MIT
- [SolidCraft](https://github.com/tangency-labs/solidcraft) 0.63.0, MIT or Apache-2.0
- [gantry3d/slicer-engine-wasm](https://github.com/gantry3d/slicer-engine-wasm) 0.2.0, the Bambu Studio slicing engine, AGPL-3.0. It runs unmodified, in its own worker in the browser and its own process on the server, and each local print preview links to its source.

brozzle itself is under the [MIT license](../LICENSE).
