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
- **Asks first.** Every print gets a card with its time, filament and plate. Only the button on that card starts it.
- **Keeps going.** Close the browser or restart the server, and it picks up where it was.
- **Keeps a record.** Designs by version, and a board of planned, running and finished prints.

## Themes

Choose Overdrive (the default), Afterglow or Block Party at the bottom of the sidebar. On a phone, tap the layers icon at the bottom right. The browser remembers your choice. All fonts are served locally and animations follow your device’s reduced motion setting.

## Why an agent can't start your printer

A chat model that can heat a nozzle by mistake is a bad idea, so the limit isn't in the prompt. brozzle has two Bambuddy keys. The agent's key can queue a job, and Bambuddy refuses to start one with it. The second key starts jobs, and only the code behind the approval button uses it: for the one job on the card, only if it hasn't changed, and once, even if the server crashes in between.

## Run it from source

There is no packaged release yet. You need:

- Node 24 and `solidcraft-cli` 0.63.0
- Bambuddy 1.4.0 with its MCP server and the Bambu Studio slicer API turned on
- two Bambuddy keys; [`test/bambuddy.ts`](test/bambuddy.ts) lists the permissions of each
- a paid ChatGPT plan, which you sign in to from the app

The printer profile is the Bambu Lab P1S for now.

```sh
npm ci && (cd web && npm ci && npm run build)
export BAMBUDDY_KEY=... BAMBUDDY_APPROVER_KEY=...
npm start
```

| Variable | Default | |
|---|---|---|
| `BAMBUDDY_URL` | `http://127.0.0.1:8000` | |
| `BAMBUDDY_KEY` | required | Queues jobs |
| `BAMBUDDY_APPROVER_KEY` | required | Starts an approved job |
| `ORIGIN` | `http://localhost:8080` | The address you open it at |
| `HOST`, `PORT` | `127.0.0.1`, `8080` | |
| `DATA_DIR` | `./data` | Chat, designs and the ChatGPT sign-in |
| `OPERATOR_MODEL` | `gpt-6.1-terra` | Slices, queues and watches the printer |
| `DESIGNER_MODEL` | `gpt-6.3-astra` | Models the part |

## License

[MIT](LICENSE)
