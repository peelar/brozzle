<p align="center">
  <img src="docs/logo.svg" width="128" alt="brozzle logo: a printer nozzle drawing the letter B">
</p>

<h1 align="center">brozzle</h1>

<p align="center"><strong>Your bro with a 3D printer.</strong></p>

Tell it what you need. It designs the part, slices it and queues it. Nothing prints until you say so. brozzle is a self-hosted web app, made for your phone, that works your Bambu Lab printers over the local network.

> **Experimental.** It has not finished a print on a real printer yet, only on simulated ones, and it has no login. Keep it on a private network.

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

A chat model that can heat a nozzle by mistake is a bad idea, so the limit isn't in the prompt. The agent has no tool that starts a print. It can slice, queue, and put up a card. Only the code behind the button on that card starts a print: for the one job on the card, only if the file, the printer and the spool are still the ones you saw, and once, even if the server crashes in between. When it isn't clear whether the printer took a job, brozzle asks you to look and doesn't send it again.

The printers' access codes are held by the server. The agent, the designer and the web app never get them. The server itself has them and could start a print, so whoever can change its code or read its data can too. [With Bambuddy](#print-through-bambuddy), a second service enforces the limit.

## Run it from source

There is no packaged release yet. You need:

- Node 24 and `solidcraft-cli` 0.63.0
- a paid ChatGPT plan, which you sign in to from the app
- a Bambu Lab X1C, X1, X1E, P1P, P1S, P2S, A1, A1 mini, A2L or H2S to print; designing works without one

```sh
npm ci && (cd web && npm ci && npm run build)
npm run engines   # the slicer, and SolidCraft's editor for the browser
npm start
```

## Connect a printer

1. On the printer's screen, in its network settings, turn on LAN Only Mode and then [Developer Mode](https://wiki.bambulab.com/en/knowledge-sharing/enable-developer-mode). Without both, the printer takes no prints from brozzle. Bambu's cloud and the Bambu Handy app don't reach the printer any more then.
2. Put a memory card or USB stick into the printer if it has none. Prints are sent there, and stay there.
3. Run `npm run connect` where brozzle runs. It asks for the IP address and the access code that the printer shows, checks them and keeps them in `DATA_DIR`, readable by that user only. With Docker: `docker exec -it <container> node scripts/connect.ts`.

A running studio notices by itself, at once with "Check again" under Connections. Run it again for each further printer, or when an address or access code changed. `npm run connect -- list` shows the printers, and `npm run connect -- remove <id>` forgets one. Give the printer a fixed address in your router.

brozzle needs the ports 8883, 990 and, for the camera of a P1 or A1, 6000 of the printer, and the ones it opens for an upload. It only talks to a device with a certificate from Bambu Lab for that printer's serial number.

What it can't do yet: print in more than one filament, print on printers with two nozzles, look through the camera of an X1, P2S, A2L or H2S, and open MakerWorld links.

The web app never asks for an access code. brozzle has no login of its own, so keep it on a network you trust.

## Print through Bambuddy

brozzle can also print through [Bambuddy](https://github.com/maziggy/bambuddy) 1.4.0. It does so as long as no printer is connected directly. The printer's access code then stays in Bambuddy, and brozzle has two keys: Bambuddy refuses to start a print with the agent's, and only the code behind the approval button uses the other.

1. [Add the printer](https://wiki.bambuddy.cool/getting-started/first-printer/) to Bambuddy.
2. In Bambuddy, turn on Settings > Authentication, the [MCP endpoint](https://wiki.bambuddy.cool/features/mcp/) under Settings > API Keys, and the Bambu Studio slicer API under Settings > Workflow > Slicer & Pipelines.
3. Make two users who aren't admins, each in a group of its own, and an [API key](https://wiki.bambuddy.cool/features/api-keys/) while signed in as each. A key can do what its user may do.
4. Run `npm run connect -- bambuddy` where brozzle runs. It asks for the address and both keys.

| User | Permissions |
|---|---|
| Agent | `printers:read`, `printers:control`, `camera:view`, `queue:read_all`, `queue:create`, `queue:update_own`, `queue:delete_own`, `queue:reorder`, `library:read_all`, `library:upload`, `library:update_own`, `library:delete_own`, `archives:read_all`, `filaments:read`, `inventory:read`, `inventory:view_assignments`, `settings:read`, `makerworld:view`, `makerworld:import` |
| Approver | `printers:read`, `printers:clear_plate`, `queue:read_all`, `queue:update_all` |

A user also needs `api_keys:create` while making the key. Take it away afterwards. brozzle refuses an agent key that may start prints (`queue:start_unreviewed` or `queue:update_all`).

## Settings

| Variable | Default | |
|---|---|---|
| `BAMBUDDY_URL` | `http://127.0.0.1:8000` | |
| `BAMBUDDY_KEY` | | Queues jobs. Goes before what `npm run connect -- bambuddy` saved, and so do the address and the other key |
| `BAMBUDDY_APPROVER_KEY` | | Starts an approved job |
| `ORIGIN` | `http://localhost:8080` | The address you open it at |
| `HOST`, `PORT` | `127.0.0.1`, `8080` | |
| `DATA_DIR` | `./data` | Chats, designs, the library and print queue, the ChatGPT sign-in, the printers with their access codes, and the saved Bambuddy keys |
| `ENGINES_DIR` | `./engines` | The slicer, and the engines for the browser |
| `SOLIDCRAFT` | `solidcraft-cli` | Path to the CAD program |
| `AGENT_MODEL` | `gpt-6.1-terra` | Talks to you, slices, queues and watches the printer |
| `DESIGNER_MODEL` | `gpt-6.3-astra` | Models the part |

## Without a server

`npm run standalone` packs the web app into `standalone/`, for any static host at the root of an address. It opens, changes, slices and shares designs in the browser and keeps them there. It has no chat and no prints.

It needs the CAD engine, which `npm run cad` builds with Rust. The first build takes about 15 minutes. [`docs/engines.md`](docs/engines.md) says why there is an engine of our own.

The optional [Alchemy v2 project](infra/README.md) serves this browser-only app on Cloudflare. Your self-hosted studio still runs without a Cloudflare account. Chats, printer access codes and approval stay on your own server.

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
- [gantry3d/slicer-engine-wasm](https://github.com/gantry3d/slicer-engine-wasm) 0.2.0, the Bambu Studio slicing engine, AGPL-3.0. It runs unmodified, in its own worker in the browser and its own process on the server, and the Slicing tab links to its source.

## License

[MIT](LICENSE)
