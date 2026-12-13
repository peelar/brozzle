<p align="center">
  <img src="docs/logo.svg" width="128" alt="brozzle logo: a printer nozzle drawing the letter B">
</p>

<h1 align="center">brozzle</h1>

<p align="center"><strong>Your bro with a 3D printer.</strong></p>

Tell it what you need. It designs the part, slices it and queues it. Nothing prints until you say so. brozzle is a self-hosted web app, made for your phone, that works your Bambu Lab printer through [Bambuddy](https://github.com/maziggy/bambuddy).

> **Experimental.** It has not finished a print on a real printer yet, and it has no login. Keep it on a private network.

<p align="center">
  <img src="docs/demo.gif" width="320" alt="Asking for a name plate, looking at the design and approving the print">
  <br>
  <sub>A real model and slicer, with a printer that doesn't exist. Waits are cut.</sub>
</p>

## What it does

- **Designs.** It models in [SolidCraft](https://github.com/tangency-labs/solidcraft) and saves every version with pictures, an STL and the editable source.
- **Slices for the purpose.** Prototype to check the fit, standard for one-offs, production for the finished product.
- **Lets you step in.** Change a design's named dimensions, edit it in SolidCraft, or look through the layers of a slicing. The chat and these tabs show the same job.
- **Asks first.** Every print gets a card with its time, filament and plate. Only the button on that card starts it.
- **Several chats.** Each has its own memory, and they can work at the same time.
- **Keeps going.** Close the browser or restart the server, and it picks up where it was.
- **Keeps a record.** Designs by version, and a board of planned, running and finished prints.
- **Shares designs.** A link or file holds the shape and its dimensions, and nothing about your studio. Whoever opens it can change them.

## Why an agent can't start your printer

A chat model that can heat a nozzle by mistake is a bad idea, so the limit isn't in the prompt. brozzle has two Bambuddy keys. The agent's key can queue a job, and Bambuddy refuses to start one with it. The second key starts jobs, and only the code behind the approval button uses it: for the one job on the card, only if it hasn't changed, and once, even if the server crashes in between.

## Run it from source

There is no packaged release yet. You need:

- Node 24 and `solidcraft-cli` 0.63.0
- a paid ChatGPT plan, which you sign in to from the app
- Bambuddy 1.4.0 to print; designing works without it

The printer profile is the Bambu Lab P1S for now.

```sh
npm ci && (cd web && npm ci && npm run build)
npm run engines   # optional: SolidCraft's editor and the slicer for the browser
npm start
```

## Connect a printer

1. [Add the printer](https://wiki.bambuddy.cool/getting-started/first-printer/) to Bambuddy. Its access code stays there.
2. In Bambuddy, turn on Settings > Authentication, the [MCP endpoint](https://wiki.bambuddy.cool/features/mcp/) under Settings > API Keys, and the Bambu Studio slicer API under Settings > Workflow > Slicer & Pipelines.
3. Make two users who aren't admins, each in a group of its own, and an [API key](https://wiki.bambuddy.cool/features/api-keys/) while signed in as each. A key can do what its user may do.
4. Run `npm run connect` where brozzle runs. It asks for the address and both keys, checks them and keeps them in `DATA_DIR`, readable by that user only. A running studio notices by itself, at once with "Check again" under Connections.

| User | Permissions |
|---|---|
| Agent | `printers:read`, `printers:control`, `camera:view`, `queue:read_all`, `queue:create`, `queue:update_own`, `queue:delete_own`, `queue:reorder`, `library:read_all`, `library:upload`, `library:update_own`, `library:delete_own`, `archives:read_all`, `filaments:read`, `inventory:read`, `inventory:view_assignments`, `settings:read`, `makerworld:view`, `makerworld:import` |
| Approver | `printers:read`, `printers:clear_plate`, `queue:read_all`, `queue:update_all` |

A user also needs `api_keys:create` while making the key. Take it away afterwards. brozzle refuses an agent key that may start prints (`queue:start_unreviewed` or `queue:update_all`).

The web app never asks for a key. brozzle has no login of its own, so keep it on a network you trust.

## Settings

| Variable | Default | |
|---|---|---|
| `BAMBUDDY_URL` | `http://127.0.0.1:8000` | |
| `BAMBUDDY_KEY` | | Queues jobs. Goes before what `npm run connect` saved, and so do the address and the other key |
| `BAMBUDDY_APPROVER_KEY` | | Starts an approved job |
| `ORIGIN` | `http://localhost:8080` | The address you open it at |
| `HOST`, `PORT` | `127.0.0.1`, `8080` | |
| `DATA_DIR` | `./data` | Chats, designs, the ChatGPT sign-in and the saved Bambuddy keys |
| `ENGINES_DIR` | `./engines` | Engines for the browser |
| `SOLIDCRAFT` | `solidcraft-cli` | Path to the CAD program |
| `AGENT_MODEL` | `gpt-6.1-terra` | Talks to you, slices, queues and watches the printer |
| `DESIGNER_MODEL` | `gpt-6.3-astra` | Models the part |

## Without a server

`npm run standalone` packs the web app into `standalone/`, for any static host at the root of an address. It opens, changes, slices and shares designs in the browser and keeps them there. It has no chat and no prints.

It needs the CAD engine, which `npm run cad` builds with Rust. The first build takes about 15 minutes. [`docs/engines.md`](docs/engines.md) says why there is an engine of our own.

## Files

| | Formats |
|---|---|
| Attach in chat | STL, STEP, 3MF, JPEG, PNG, WebP |
| Open in the browser | SolidCraft (`.json`, `.sc`), STEP, STL, 3MF |
| Download | STL, the SolidCraft source, G-code |

Only a SolidCraft design has dimensions to change. The others come in as a fixed shape.

## Engines

`npm run engines` downloads these and checks each file against [`src/engines.json`](src/engines.json). They aren't part of this repository.

- [SolidCraft](https://github.com/tangency-labs/solidcraft) 0.63.0, MIT or Apache-2.0
- [gantry3d/slicer-engine-wasm](https://github.com/gantry3d/slicer-engine-wasm) 0.2.0, the Bambu Studio slicing engine, AGPL-3.0. It runs unmodified in its own worker, and the Slicing tab links to its source.

## License

[MIT](LICENSE)
