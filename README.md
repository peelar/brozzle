<p align="center">
  <img src="docs/logo.svg" width="128" alt="brozzle logo: a printer nozzle drawing the letter B">
</p>

<h1 align="center">brozzle</h1>

<p align="center"><strong>Your bro with a 3D printer.</strong></p>

Tell it what you need. It designs the part, slices it and queues it. Nothing prints until you say so. Brozzle runs on your Mac or a server you host and works with Bambu Lab printers over the local network.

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

The printers' access codes are held by the server. The setup form sends the code to your server once. The server never returns stored codes to the browser, agent or designer. The server itself has them and could start a print, so whoever can change its code or read its data can too. [With Bambuddy](#print-through-bambuddy), a second service enforces the limit.

## Try it in the browser

[Open Brozzle](https://brozzle.peelar.dev/chat) and choose **Continue in browser**. Pick a printer profile and filament or skip to an editable key tag or your own file. Browser slicing defaults to a Bambu Lab P1S with a 0.4 mm nozzle, textured PEI plate and Bambu PLA Basic. Change the defaults under **Printer profile**. The browser keeps designs and settings locally. To connect a printer or design with AI, [get the Mac app](#desktop-app) or run your own server.

## Run it from source

To run the self-hosted studio from source, you need:

- Node 24 and `solidcraft-cli` 0.63.0
- a paid ChatGPT plan or an [OpenAI-compatible API token](#api-tokens) for built-in chat, or [your own AI client over MCP](#use-your-own-ai-client-over-mcp)
- a Bambu Lab X1C, X1, X1E, P1P, P1S, P2S, A1, A1 mini, A2L or H2S to print; designing works without one

```sh
npm ci && (cd web && npm ci && npm run build)
npm run engines   # the slicer, and SolidCraft's editor for the browser
npm start
```

## Use your own AI client over MCP

Run Brozzle as a design and printing backend. Your MCP client uses its own model and subscription. You can leave Brozzle signed out. The studio keeps the designs, runs SolidCraft and the slicer, and shows the approval card.

After installing the dependencies and engines above, run these commands from the repository root. This example uses Codex and starts Brozzle in the background.

```sh
export BROZZLE_MCP_TOKEN="$(openssl rand -hex 32)"
codex mcp add brozzle --url http://127.0.0.1:8080/mcp --bearer-token-env-var BROZZLE_MCP_TOKEN
mkdir -p data
nohup node src/server.ts >data/brozzle.log 2>&1 </dev/null &
echo $!  # save this PID to stop the server with kill
codex
```

Codex remembers the variable name. Keep the same secret available to both processes on future launches. For other clients, use Streamable HTTP at `/mcp` with `Authorization: Bearer <token>`. To revoke access, unset or rotate the token and restart Brozzle. This token is separate from all AI and printer credentials.

Try asking **“Design a 30 × 20 × 5 mm block in Brozzle. Show me the preview and STL, then estimate a prototype in PLA for a P1S with a 0.4 mm nozzle. Don't queue it.”**

- Use `find_commands` and `build_design` to model a part. Each successful build saves a version. To revise one, use `list_designs` and `inspect_design`, then supply its `design_id` and latest `version` with the changes. A stale edit fails.
- Use `design_file` to get an STL's library ID, `find_presets` to choose compatible profiles and `slice_model` to get time, filament and a G-code link. Without a printer, specify the printer profile explicitly.
- To print without signing in to Brozzle, use `npm run connect` on the host. Refresh your client's tools after changing the printer connection. Check `get_printer_status`, then use `add_to_queue` and `request_print`. Open the returned studio link to review and approve or decline. Use `print_status` to check the outcome. Closing your client leaves the queue and approval cards in Brozzle.

**Keep the studio private.** The token protects only `/mcp`. Anyone with access to the full studio can approve prints. For a remote client, expose only the exact `/mcp` path through HTTPS and keep the studio and its download links on a network you trust. Set `ORIGIN` to the studio address you open for approval. The client can read the shared library and queue and add versions and held jobs. Give it access only if you trust it.

## API tokens

Choose **Use an API token** over HTTPS or on localhost. Brozzle shows the model and destination before you submit. **Check and save** sends a short test request that may incur a charge. The studio saves the token on the server. Anyone who can reach the studio can use your API quota.

For another OpenAI-compatible provider, set `OPENAI_BASE_URL` and `OPENAI_MODEL` on the host before starting Brozzle. Use a model with streaming Chat Completions, tool calls and image input. Chat and design use the same API model. Changing the endpoint requires entering a token for that endpoint.

If you set up the studio with a token, verify it again in **Connections** on each browser you use to manage printers. Updating the token there revokes other browsers’ printer setup sessions. A studio originally set up with ChatGPT keeps its original owner.

## Desktop app

On an Apple silicon Mac, [download Brozzle](https://github.com/peelar/brozzle/releases/latest/download/brozzle-macos-arm64.zip), unzip it, and move `Brozzle.app` to Applications. The app is ad-hoc signed. It includes Node, SolidCraft, the slicer and a local Brozzle server.

1. Open Brozzle. Sign in with ChatGPT or use an API token to design with AI. Choose **Open a design instead** to work with a file.
2. Choose **Set up printer** or **Skip for now**. You can save designs, download an STL for your own slicer or export G-code from **Slicing**. To print directly from Brozzle, add a Bambu printer under **Connections**. You still approve each print.
3. Choose **Studio → Open Page in Browser** to work in a browser on the same Mac. Save to **Studio** to share a version. Chats, saved studio designs, the queue and print history belong to the same server. Unsaved changes, browser-only saves and manual slice previews stay in that client.

The app keeps its studio under `~/Library/Application Support/Brozzle/studio`. It listens on the Mac’s loopback interface and remembers its port when available. Anyone on this Mac who can reach the address can access the studio. Keep Brozzle running while using it from a browser. Quitting stops the server. It does not stop a physical print already underway. The public web app has its own browser library.

**Studio → Change Studio…** switches between **Use this Mac** and an existing server. A previously saved server still opens on upgrade. Switching keeps each studio’s data separate. Remote servers need HTTPS, with HTTP also allowed on loopback. Keep them on a trusted network.

For development, install the source prerequisites above and build the web app, then run:

```sh
npm ci --prefix desktop
npm start --prefix desktop
```

To use an existing server for one launch, pass `--studio=https://studio.example.com` or set `BROZZLE_STUDIO_URL`. To package locally, install the engines with `npm run engines` and `npm run cad`, then run `npm run package --prefix desktop` on Apple silicon. The app is in `desktop/dist/Brozzle-darwin-arm64/`.

**Download for Mac** in the browser studio points to the latest desktop release. Use `VITE_DESKTOP_DOWNLOAD_URL` at build time to point a custom build to another HTTPS installer URL.

To try both clients without a printer or account, build the web app with `npm run build --prefix web`, run `node web/test/browser/fake-server.ts` in one terminal, and open the printed address in the browser and in Desktop with `--studio`. This simulator resets when stopped. `npm run test --prefix desktop` checks the same two-client flow after the web build. Install Chromium with `npx --prefix web playwright install chromium` if needed and use `npm run engines -- solidcraft` to include the full editor check.

### Automatic Mac updates

If you use v0.2.0 or earlier, download a newer build once. Put `Brozzle.app` in `/Applications` or `~/Applications` and launch it. Use a folder where your user can replace the app. A copy running from Downloads or a development checkout leaves background updates off.

Brozzle installs a per-user launchd agent at `~/Library/LaunchAgents/io.github.peelar.brozzle.updater.plist`. It checks GitHub for a newer stable release at login and hourly. While Brozzle runs, it stages the download under `~/Library/Application Support/Brozzle/updates`. Save your changes and choose **Restart for v…** when ready. If Brozzle is closed at the next check, the agent replaces it without opening it. The studio data directory stays in place.

Use **Brozzle → Check for Updates…** to check immediately. Turn off **Brozzle → Automatically Check for Updates** to remove the background agent, including before uninstalling. With automatic checks off, the manual command opens the GitHub release page.

The updater checks the ZIP size and SHA-256 digest published by GitHub, validates the bundle ID, version, architecture and macOS code signature, and swaps the bundles atomically. Distribution trusts the GitHub repository and release metadata. The ad-hoc signature checks integrity and does not establish an Apple-verified publisher identity.

### Desktop release

With Xcode Command Line Tools installed, run `npm run release:mac --prefix desktop` on macOS to build the Apple silicon release. It creates `brozzle-macos-arm64.zip` and its SHA-256 checksum in `desktop/dist/v<version>/`, using the version in `desktop/package.json`. The ZIP preserves the ad-hoc signature and the app bundle's symlinks. The build checks the Node and SolidCraft downloads against pinned SHA-256 digests and installs the server’s production dependencies from the root lockfile. Test the extracted app by setting `BROZZLE_DESKTOP_BINARY` to the absolute path of `Brozzle.app/Contents/MacOS/Brozzle` when running `npm test --prefix desktop`.

Attach the ZIP and its checksum to the versioned GitHub release. Keep the asset filename `brozzle-macos-arm64.zip` so the studio can link directly to the latest download.

## Connect a printer

1. On the printer's screen, in its network settings, turn on LAN Only Mode and then [Developer Mode](https://wiki.bambulab.com/en/knowledge-sharing/enable-developer-mode). Without both, the printer takes no prints from brozzle. Bambu's cloud and the Bambu Handy app don't reach the printer any more then.
2. Put a memory card or USB stick into the printer if it has none. Prints are sent there, and stay there.
3. Open **Connections** over HTTPS or on localhost. Verify the owner’s ChatGPT account or API token once on this browser, then choose **Connect printer**. Enter the private IPv4 address and eight-character access code shown on the printer, optionally give it a name, and choose **Check and save**. The server checks its certificate and reads its status before saving. This does not start a print.
4. Repeat for more printers, or to update a printer’s address or access code. The serial number identifies an existing printer. Give it a fixed address in your router.

The first ChatGPT account or API token owns printer setup. On upgrade this is the account already saved on the server. Set up a new studio on a trusted network. Changing the chat account does not transfer ownership. The same verification enables printer setup for up to 30 days in that browser. Older installs have no browser session, so sign in once on each device you want to use for setup. To revoke all browser sessions, remove `DATA_DIR/printer-sessions.json` on the host. To transfer ownership, sign in with the intended account, stop Brozzle, remove only `DATA_DIR/printer-owner` and restart. This verification protects adding or updating printers only. Anyone who can reach the studio can still use chat and approve jobs.

For setup from the host, run `npm run connect` or `docker exec -it <container> node scripts/connect.ts`. Use `npm run connect -- list` to see the printers and `npm run connect -- remove <id>` to forget one.

brozzle needs the ports 8883, 990 and, for the camera of a P1 or A1, 6000 of the printer, and the ones it opens for an upload. It only talks to a device with a certificate from Bambu Lab for that printer's serial number.

What it can't do yet: print in more than one filament, print on printers with two nozzles, look through the camera of an X1, P2S, A2L or H2S, and open MakerWorld links.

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
| `BROZZLE_MCP_TOKEN` | Unset (disabled) | Shared bearer token for external MCP clients |
| `ORIGIN` | `http://localhost:8080` | The address you open it at |
| `HOST`, `PORT` | `127.0.0.1`, `8080` | |
| `DATA_DIR` | `./data` | Chats, designs, the library and print queue, AI credentials, the printers with their access codes, and the saved Bambuddy keys |
| `ENGINES_DIR` | `./engines` | The slicer, and the engines for the browser |
| `SOLIDCRAFT` | `solidcraft-cli` | Path to the CAD program |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | API base URL for token access. Use HTTPS or loopback HTTP |
| `OPENAI_MODEL` | `gpt-4.1` | Chat and design with a token |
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
