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

What the browser slices is an estimate with layers and G-code to download. What gets printed is sliced on the server, with the same engine in a process of its own, or by Bambuddy when the studio prints through it. A print starts only from the card in the chat.
