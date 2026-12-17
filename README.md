<p align="center">
  <img src="docs/logo.svg" width="128" alt="brozzle logo: a printer nozzle drawing the letter B">
</p>

<h1 align="center">brozzle</h1>

<p align="center"><strong>Your bro with a 3D printer.</strong></p>

Tell it what you need. It designs the part, slices it and queues it. Nothing prints until you say so. Brozzle runs on your Mac or a server you host and works with Bambu Lab printers over the local network.

> **Experimental.** It has not finished a print on a real printer yet, only on simulated ones. Keep the studio on a trusted network and use HTTPS for remote access.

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

[Open Brozzle](https://brozzle.peelar.dev/chat) and choose **Try it in the browser**. Open your own file, a shared link or an editable key tag to look at, adjust, slice and download. Browser slicing defaults to a Bambu Lab P1S with a 0.4 mm nozzle, textured PEI plate and Bambu PLA Basic. Change the defaults under **Settings → Printer**. The browser keeps designs and settings locally. To connect a printer or design with AI, [get the Mac app](#desktop-app) or run your own server.

## Run it from source

To run the self-hosted studio from source, you need:

- Node 24 and `solidcraft-cli` 0.63.0
- a paid ChatGPT plan or an [OpenAI-compatible API token](#api-tokens) for built-in chat, or [your own AI client over MCP](#use-your-own-ai-client-over-mcp)
- a Bambu Lab X1C, X1, X1E, P1P, P1S, P2S, A1, A1 mini, A2L or H2S to print; designing works without one

```sh
npm ci && (cd web && npm ci && npm run build)
npm run engines   # the slicer, local dictation and SolidCraft's editor for the browser
npm run access -- invite
npm start
```

Open `http://localhost:8080`, choose **Create account** and enter the invitation. It works once and expires in 24 hours. In Docker, run `docker exec -it brozzle npm run access -- invite` in the running container. For a remote server set `HOST=0.0.0.0` and `ORIGIN` to the exact public HTTPS origin without a trailing slash. Preserve the Host header at your reverse proxy and disable buffering for event streams.

## Accounts and private workspaces

Brozzle uses Better Auth with email and a password of at least 12 characters. Each user gets one workspace. Chats, printer setup, AI credentials, agent keys, drafts, saved designs and queues belong to that workspace. An AI subscription is optional. Only invite people you trust with access to the studio host’s network and compute resources. Email delivery is optional. Without it, email is a login name and the host provides recovery codes.

- Run `npm run access -- invite` for each additional account. Leave open registration off on shared networks.
- On phones, **…** in Settings opens Memories and MCP. **Settings → Account** lists sessions and lets you revoke them or change your password. Changing or recovering a password ends all browser sessions. Revoke agent keys separately.
- To recover access, verify the person’s identity, run `npm run access -- recover ACCOUNT_EMAIL` on the host and give them the single-use code privately. Choose **Forgot password?** on the login screen.
- Stop the studio before backing up all of `DATA_DIR`. Keep the account database, session secret and workspace folders together and private. Use `npm run access -- workspace ACCOUNT_EMAIL` to find the folder ID.

### Account email

Set up a sending domain with [Cloudflare Email Sending](https://developers.cloudflare.com/email-service/get-started/send-emails/). Workers Free only sends to verified destination addresses. Use Workers Paid to reach other recipients. Set `MAIL_FROM`, `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` on the studio server and restart it. Use a dedicated token with **Email Sending: Edit** on that account. Keep the token out of the web build and source control.

- New users receive an eight-digit code at signup. Enter it in **Settings → Verify your email** within 10 minutes. Existing users can select **Send verification code** there. Verification is optional for using the studio.
- After verification, **Forgot password?** sends a single-use recovery code valid for one hour. Select **I have a code** for manual recovery.
- Run `npm run access -- invite ACCOUNT_EMAIL` on the host with the same mail settings and the public HTTPS `ORIGIN`. The invitation code works once within 24 hours. Anyone with the code can redeem it. The command without an address still prints a code locally.

**Upgrade from the single-user server**. Back up the old data first. This release creates fresh workspaces under `DATA_DIR/workspaces`. It leaves old files in place and does not adopt previous credentials, queue entries, chats or designs. Export designs you need before upgrading. Finish pending jobs first, then register, reconnect printers and create new agent keys. Global printer and MCP credentials no longer configure the server.

Sign in with ChatGPT in the first chat or in **Settings → Agents**. When Brozzle runs on another computer than your browser, ChatGPT’s last page can’t load: copy its address and paste it into Brozzle. Only one sign-in at a time can be open on the computer that runs Brozzle, also counting other apps such as Codex. A sign-in from an earlier version keeps working until you replace it.

With a ChatGPT subscription, choose the models in **Settings → Agents → Models**. **Conversation** applies to existing and new chats in your workspace. The default is GPT-6.2 Sol unless the host sets `AGENT_MODEL`. **Design** is the model that models parts, from the next part the designer starts. The default is GPT-6.3 Astra unless the host sets `DESIGNER_MODEL`. API token settings are independent.

## Describe a part in chat

Use **Add photos** for JPEG, PNG or WebP references. The paperclip also accepts STL, STEP, STP and 3MF models and small UTF-8 specifications in TXT, Markdown, CSV or JSON. Paste or drop files into the message, then remove any you don’t want to send. Text references can total 64 KB per message. The entire upload must fit in 100 MB.

Press **Dictate**, allow microphone access, then choose **Done** to transcribe. Edit the text before sending. Cancel or press Escape to discard the recording. Clips stop automatically at two minutes. Your AI provider sees the message you send. Dictation needs HTTPS or localhost and has no paid transcription service.

On Apple silicon, Brozzle Desktop keeps audio on the Mac and defaults to **Cohere Transcribe 2** for both local and remote studios. The first dictation offers a 2.35 GB download from Hugging Face. The app verifies the model before use and caches it in `~/Library/Caches/Brozzle`. Choose **Studio → Cohere Transcribe 2…** to switch models or retry a download. The app uses Whisper during the download and if native transcription fails.

In the web app, **Done** sends the recording to your signed-in studio when its Cohere model is ready. Brozzle processes audio in memory, one clip at a time. If the server is busy, unavailable or fails to transcribe, the browser uses multilingual Whisper Base locally (about 60 MB, cached when possible). For a source install run `npm run engines -- speech` to install Whisper.

The Linux x86-64 Docker image runs Cohere on CPU. On startup it checks `DATA_DIR/speech` for the verified model and downloads it from Hugging Face if missing. Allow 3 GB of free disk space for the first download. Set `COHERE_HELPER=` to keep browser audio on the device. Restart after a failed download to retry.



Brozzle designs a first version right away, with sizes it chose where you gave none, and names those assumptions. Correct any of them on the model: open the version, choose **Adjust**, change the dimensions and save a new version. Sizes of other things the part fits, such as the display a case holds or the shelf it stands on, are dimensions too, so correcting a measurement corrects the part.

Only when a part must fit one particular thing whose size can't be guessed, such as the inside of your drawer, Brozzle asks first. The form asks for that thing's sizes in millimetres. Choose **Use measurements**, or **Skip** to start from typical sizes.

While a part is designed, the chat shows the model and adds each step as it is built. Select it to turn the model around. With reduced motion set on your device, each change appears at once.

### Measure from a photo

In the measurement form, choose **Measure from photo**. Place a white paper square of known size beside the object on a darker surface. Keep the square and the edge you want to measure in the same plane. Enter the square’s side in millimetres. Check the four highlighted corners or mark them in order, then mark the two ends of the edge. Drag to refine. **Use estimate** fills one field. You can still edit it.

The measurement photo stays on this device. The agent receives the submitted sizes and which ones are estimates. Check critical dimensions by hand.

## Check a design

New versions saved to the studio show **Design checks** for wall thickness, overhangs in the saved orientation and overlap between bodies. The designer can also specify overall dimensions and vertical hole locations and diameters to check on each revision. Select **Locate on model** where a finding has a position. Incomplete checks leave the result unknown.

## Repair and remix

In a connected studio, open **Repair or remix an STL** or choose **Repair & remix** on a saved version. Binary STLs up to 8 MiB use millimetres. Inspect the mesh, preview a change, compare it with the original and save a separate design. Repair can remove duplicate and degenerate faces and correct reversed faces. Missing surfaces and disconnected shells need manual work.

A clean mesh can be scaled uniformly. On a flat rectangular plate with up to 32 round vertical through-holes, choose a hole and change its centre or diameter. The dashed outline marks the original position. Brozzle rebuilds the plate with editable dimensions and checks every hole before saving. It refuses overlapping holes and holes that reach the edge.

## Test an opening

Ask in chat or open the latest studio version and choose **Test an opening**. Choose the independent length that controls a rectangular opening, its height, the wall thickness and three widths. Brozzle makes a separate upright strip with openings A, B and C. Use the same orientation, material and print settings as the part.

Choose **Prepare strip** to compare time and filament with the whole part, or download the strip STL. Printing from Brozzle still requires your approval. After trying the strip, choose **I have the strip**. Select the smallest comfortable opening and review the rebuilt model before saving a new version. **None worked** records the problem without changing the model.

Results belong to the tested version. They only establish fit through the sample wall. Check alignment and access on the assembled part separately.

## Projects

Open **Projects** in a connected studio to group saved design versions, chats and purchased parts. Pin a specific revision with its requirement and fit test. Newer revisions stay separate until you choose one. The agent can read a linked project, update it on request and run assembly checks.

Use **Add part** to enter a variant, quantity, unit cost, dimension source and supplier links. **Start from** copies a part from a project in this workspace. Check the box beside a part when you have it. **Shopping list** shows only missing parts and lets you copy their specifications and links.

### Assembly

Choose **Place in assembly** in the part editor. Enter a rectangular outline or import a STEP model. Position its front left bottom corner in the saved design’s XYZ coordinates, in millimetres. Measure mounting hole centres from that corner. For a plug, choose the face and distance it travels when unplugged.

**Assembly** compares one pinned print at a time with the placed components. Toggle layers to see inside. Checks use axis-aligned bounding boxes, manually specified vertical holes and straight access paths. Recesses in a STEP model can cause false warnings. Each part has one placement regardless of quantity. Add separate rows for additional placements. Contact is allowed. Check real clearances and fastener fit before printing.

Reference models stay in the studio workspace. They never enter the design’s STL or slicer input.

### Assembly instructions

For a design printed as several parts, ask in chat how to put it together. Brozzle writes the steps and shows them on the saved version as **Assembly instructions**. Each step brings its parts in from one side, using the saved parts at their real size. Choose **Next** or a step to watch it, **Replay** to see it again, and drag to turn the model.

The agent chooses how the parts fit together. The studio refuses parts that overlap or float, and warns when a part hits another on its way in. Screws and other parts that weren’t designed here appear only in the text. Check the fit on the printed parts.

## Memories

Brozzle can remember preferences you state in chat, such as “I prefer rounded corners on storage trays.” When it saves one, the chat links to **Settings → Memories**. You can also add, edit or delete preferences there. Each workspace holds up to 24 memories of 240 characters each.

Memory is on by default. The chat and design agents include saved preferences in requests to your AI provider. Switch **Use memories** off to pause learning and recall while keeping the list. Removing a memory leaves earlier messages intact.

## Use your own AI client over MCP

Sign in to Brozzle, open **Settings → MCP**, name the client and choose an expiry. Leave both permissions off for design and slicing alone. Enable **Allow projects, assembly checks, fit tests and remixes** to work on projects and saved meshes. **Allow printer status and held jobs** separately enables status and requests for human review. Existing keys retain their permissions. Copy the key once into your client’s secret store as `BROZZLE_MCP_TOKEN`. Use **Test connection** to check it. For Codex with the default server address run

```sh
codex mcp add brozzle --url http://localhost:8080/mcp --bearer-token-env-var BROZZLE_MCP_TOKEN
```

The client supplies the AI model and subscription. No ChatGPT or API connection in Brozzle is required. Other clients use Streamable HTTP at `/mcp` with `Authorization: Bearer <key>`. The MCP page has setup snippets, live draft previews, last-use times and revocation. A key works only on MCP. Keep keys out of prompts and source control.

Ask the client to search the API, model and measure a part, then save a version. Review prints in a signed-in browser, even after the client disconnects. See [the agent guide](docs/agents.md) for executable examples, limits, retries and the benchmark.

## Share a design or project

On a design, choose **… → Share link**. On a project, choose the share button next to its name. Pick when the link expires and create it. The same dialog lists that design's or project's links, to copy or revoke.

A design link shows every version of the design, including versions saved later. Anyone with it can preview each version, download its STL and editable model, or sign in to save an independent copy. A project link shows the project as it changes: its name, its pinned design versions with the same downloads, and its parts with name, variant, quantity and supplier link. Links exclude chats, version notes, project requirements, part costs and whether parts are owned, and credentials. Check model, part and parameter names before sharing. Links made before whole designs could be shared still show their one version. Expiry or revocation blocks future downloads. Copies already saved stay with their recipients. Portable files and self-contained links made in the editor cannot be revoked.

## API tokens

Choose **Use an API token** over HTTPS or on localhost. Brozzle shows the model and destination before you submit. **Check and save** sends a short test request that may incur a charge. The studio saves the token on the server. Built-in chat in this workspace can use your API quota.

For another OpenAI-compatible provider, set `OPENAI_BASE_URL` and `OPENAI_MODEL` on the host before starting Brozzle. Use a model with streaming Chat Completions, tool calls and image input. Chat and design use the same API model. Changing the endpoint requires entering a token for that endpoint.

## Desktop app

On an Apple silicon Mac, run this in Terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/peelar/brozzle/main/desktop/install.sh | sh
```

It downloads the latest release, checks its checksum and signature, puts `Brozzle.app` in Applications and opens it. Run it again to reinstall. The app includes Node, SolidCraft, the slicer and a local Brozzle server.

The app is ad-hoc signed, not notarized by Apple. macOS checks only apps downloaded through a browser, so the installer avoids its warning. If you [download the ZIP](https://github.com/peelar/brozzle/releases/latest/download/brozzle-macos-arm64.zip) instead, macOS says it can't verify Brozzle. Choose **Done**, then **Open Anyway** under **System Settings → Privacy & Security**.

1. Open Brozzle. There is no account to create. Sign in with ChatGPT or use an OpenAI-compatible API token, then set up a printer or skip it. You can also open a design instead.
2. You can save designs, download an STL for your own slicer or export G-code from **Printing → Add item**. To print directly from Brozzle, add a Bambu printer in the first run or under **Settings → Printer**. You still approve each print.
3. Choose **Studio → Open Page in Browser** to work in a browser on the same Mac. Save to **Studio** to share a version. Chats, saved studio designs, the queue and print history belong to the same server. Unsaved changes, browser-only saves and browser-only print previews stay in that client.

The app keeps its studio under `~/Library/Application Support/Brozzle/studio`. It listens on the Mac’s loopback interface and remembers its port when available. **Open Page in Browser** signs that browser in with a code that works once. **Settings → Account → Devices** signs it out again. Keep Brozzle running while using it from a browser. Quitting stops the server. It does not stop a physical print already underway. The public web app has its own browser library.

**Studio → Change Studio…** switches between **Use this Mac** and an existing server. A previously saved server still opens on upgrade. Switching keeps each studio’s data separate. Remote servers need HTTPS, with HTTP also allowed on loopback. Keep them on a trusted network.

### Use it from your phone

[Tailscale](https://tailscale.com) gives the studio a private HTTPS address that only devices in your own network can reach, at home or away.

1. Install Tailscale on the Mac and on the phone, and sign in to both with the same account. [Turn on HTTPS certificates](https://tailscale.com/kb/1153/enabling-https) once.
2. In Brozzle, open **Settings → Account → Use from my phone** and choose **Turn on**.
3. Scan the QR code with the phone’s camera. It signs in one device and works for 10 minutes.

Keep the Mac awake and Brozzle running. **Turn off** removes the address again. Brozzle leaves the other addresses in Tailscale alone, and takes port 443, 8443 or 10000, whichever is free first.

A studio you run from source on `localhost` can do the same. One with an HTTPS `ORIGIN` shows the QR code for that address, without Tailscale.

### Develop the app

Install the source prerequisites above and build the web app, then run:

```sh
npm ci --prefix desktop
npm start --prefix desktop
```

To use an existing server for one launch, pass `--studio=https://studio.example.com` or set `BROZZLE_STUDIO_URL`. To package locally, install the engines with `npm run engines` and `npm run cad`, then run `npm run package --prefix desktop` on Apple silicon. The app is in `desktop/dist/Brozzle-darwin-arm64/`.

**Download for Mac** in the browser studio points to the latest desktop release. Use `VITE_DESKTOP_DOWNLOAD_URL` at build time to point a custom build to another HTTPS installer URL.

The sidebar shows the Mac app's version, or in a browser the commit the studio was built from. Images and the Cloudflare studio pass it as `VITE_REVISION` at build time; a build without it shows none.

To try both clients without a printer or account, build the web app with `npm run build --prefix web`, run `node web/test/browser/fake-server.ts` in one terminal, and open the printed address in the browser and in Desktop with `--studio`. This simulator resets when stopped. `npm run test --prefix desktop` checks the same two-client flow after the web build. Install Chromium with `npx --prefix web playwright install chromium` if needed and use `npm run engines -- solidcraft` to include the full editor check.

### Automatic Mac updates

If you use v0.2.0 or earlier, download a newer build once. Put `Brozzle.app` in `/Applications` or `~/Applications` and launch it. Use a folder where your user can replace the app. A copy running from Downloads or a development checkout leaves background updates off.

Brozzle installs a per-user launchd agent at `~/Library/LaunchAgents/io.github.peelar.brozzle.updater.plist`. It checks GitHub for a newer stable release at login and hourly. While Brozzle runs, it stages the download under `~/Library/Application Support/Brozzle/updates`. Save your changes and choose **Restart for v…** when ready. If Brozzle is closed at the next check, the agent replaces it without opening it. The studio data directory stays in place.

Use **Brozzle → Check for Updates…** to check immediately. Turn off **Brozzle → Automatically Check for Updates** to remove the background agent, including before uninstalling. With automatic checks off, the manual command opens the GitHub release page.

The updater checks the ZIP size and SHA-256 digest published by GitHub, validates the bundle ID, version, architecture and macOS code signature, and swaps the bundles atomically. Distribution trusts the GitHub repository and release metadata. The ad-hoc signature checks integrity and does not establish an Apple-verified publisher identity.

### Desktop release

With Xcode Command Line Tools installed, run `npm run release:mac --prefix desktop` on macOS to build the Apple silicon release. It creates `brozzle-macos-arm64.zip` and its SHA-256 checksum in `desktop/dist/v<version>/`, using the version in `desktop/package.json`. The ZIP preserves the ad-hoc signature and the app bundle's symlinks. The build checks the Node and SolidCraft downloads against pinned SHA-256 digests and installs the server’s production dependencies from the root lockfile. Test the extracted app by setting `BROZZLE_DESKTOP_BINARY` to the absolute path of `Brozzle.app/Contents/MacOS/Brozzle` when running `npm test --prefix desktop`.

Attach the ZIP and its checksum to the versioned GitHub release. Keep the asset filename `brozzle-macos-arm64.zip` so the studio can link directly to the latest download.

## Prepare a print

Open **Printing → Add item**, choose a design, quality and filament, then select **Prepare**. Brozzle slices the model into layers to estimate print time and material use. You can inspect the layers and download G-code without a printer.

On a saved studio design, select **Send to printer**. A single available printer opens directly in print settings. If you have multiple printers or a paired computer, choose a destination first. You can also select **Preview only** in the printer list. Review the settings and select **Prepare**. Select **Add to queue** to hold the job. From the queue, **Start print** opens a review. Only **Approve print** starts the printer. No AI subscription is required. For a browser-only preview, use **Prepare for printer** first so you can review the file the printer will receive.

**Printing** shows the queue, print history and previews. A green dot means connected. An amber warning means a printer or its connection needs attention.

### Print via a computer

The connector is an outbound client for a full Brozzle studio. It needs Node 24 and just [scripts/connector.ts](scripts/connector.ts). It opens no listening port. In **Settings → Printer**, choose **Pair computer** and store the token on the receiving computer as `BROZZLE_CONNECTOR_TOKEN`. Use a private environment file outside the repository.

- Set `BROZZLE_STUDIO` to the studio’s HTTPS origin. Plain HTTP is allowed only on loopback.
- Set `BROZZLE_INBOX` to a dedicated local folder. Run one connector per inbox and key. Keep it separate from any folder that automatically starts prints.
- For optional local slicing, set `PRUSASLICER` to the absolute path of the [PrusaSlicer CLI](https://github.com/prusa3d/PrusaSlicer/wiki/Command-Line-Interface) and `PRUSASLICER_PROFILE` to an absolute path to a trusted exported FFF `.ini`. Disable binary G-code and post-processing scripts. Without these settings the connector only saves STLs.
- For optional Klipper delivery, also set `MOONRAKER_URL` to the local Moonraker HTTPS origin or a loopback address, and `MOONRAKER_API_KEY` to its API key. The connector [uploads the local G-code](https://moonraker.readthedocs.io/en/latest/external_api/file_manager/) with printing disabled. Inspect it and start the print yourself in your printer interface.

Run `node --env-file=/path/to/connector.env scripts/connector.ts` to check every five seconds, or append `--once` to collect at most one transfer. On a saved design version, choose **Send to printer → Send STL**. You can cancel until pickup begins. The connector checks the size and SHA-256 digest of the binary STL (up to 64 MiB), then saves files named after the transfer ID. The studio receives only the outcome and the original checksum. The local profile, G-code and Moonraker key stay off the studio.

Keep the hidden receipt files in the inbox. If an acknowledgement is lost, the connector reports the same outcome without sending the file again. After an interruption, a claimed transfer can take 15 minutes to appear as failed. Check the inbox and Moonraker before sending another copy. Revoking the connector stops future requests and leaves files already delivered in place.

## Connect a printer

1. On the printer's screen, in its network settings, turn on LAN Only Mode and then [Developer Mode](https://wiki.bambulab.com/en/knowledge-sharing/enable-developer-mode). Without both, the printer takes no prints from brozzle. Bambu's cloud and the Bambu Handy app don't reach the printer any more then.
2. Put a memory card or USB stick into the printer if it has none. Prints are sent there, and stay there.
3. Open **Settings → Printer** over HTTPS or on localhost. Sign in to your Brozzle account and choose **Connect printer**. Enter the private IPv4 address and eight-character access code shown on the printer, optionally give it a name, and choose **Check and save**. The server checks its certificate and reads its status before saving. This does not start a print.
4. Repeat for more printers, or to update a printer’s address or access code. The serial number identifies an existing printer. Give it a fixed address in your router.

For setup on the host use `npm run connect -- ACCOUNT_EMAIL`. Add `list` to see the printers or `remove ID` to forget one. In Docker prefix the command with `docker exec -it brozzle`. Replace ACCOUNT_EMAIL with the owner’s Brozzle email.

brozzle needs the ports 8883, 990 and, for the camera of a P1 or A1, 6000 of the printer, and the ones it opens for an upload. It only talks to a device with a certificate from Bambu Lab for that printer's serial number.

What it can't do yet: print in more than one filament, print on printers with two nozzles, look through the camera of an X1, P2S, A2L or H2S, and open MakerWorld links.

## Print through Bambuddy

brozzle can also print through [Bambuddy](https://github.com/maziggy/bambuddy) 1.4.0. It does so as long as no printer is connected directly. The printer's access code then stays in Bambuddy, and brozzle has two keys: Bambuddy refuses to start a print with the agent's, and only the code behind the approval button uses the other.

1. [Add the printer](https://wiki.bambuddy.cool/getting-started/first-printer/) to Bambuddy.
2. In Bambuddy, turn on Settings > Authentication, the [MCP endpoint](https://wiki.bambuddy.cool/features/mcp/) under Settings > API Keys, and the Bambu Studio slicer API under Settings > Workflow > Slicer & Pipelines.
3. Make two users who aren't admins, each in a group of its own, and an [API key](https://wiki.bambuddy.cool/features/api-keys/) while signed in as each. A key can do what its user may do.
4. Run `npm run connect -- ACCOUNT_EMAIL bambuddy` where brozzle runs. It asks for the address and both keys.

| User | Permissions |
|---|---|
| Agent | `printers:read`, `printers:control`, `camera:view`, `queue:read_all`, `queue:create`, `queue:update_own`, `queue:delete_own`, `queue:reorder`, `library:read_all`, `library:upload`, `library:update_own`, `library:delete_own`, `archives:read_all`, `filaments:read`, `inventory:read`, `inventory:view_assignments`, `settings:read`, `makerworld:view`, `makerworld:import` |
| Approver | `printers:read`, `printers:clear_plate`, `queue:read_all`, `queue:update_all` |

A user also needs `api_keys:create` while making the key. Take it away afterwards. brozzle refuses an agent key that may start prints (`queue:start_unreviewed` or `queue:update_all`).

## Settings

| Variable | Default | |
|---|---|---|
| `MAIL_FROM` | Unset | Sender address on a domain configured for Cloudflare Email Sending |
| `CLOUDFLARE_ACCOUNT_ID` | Unset | Cloudflare account that owns the sending domain |
| `CLOUDFLARE_API_TOKEN` | Unset | Dedicated server token with Email Sending edit permission |
| `OPEN_REGISTRATION` | Unset | Set to `1` to allow signup without an invitation after the first account |
| `ORIGIN` | `http://localhost:8080` | The address you open it at |
| `HOST`, `PORT` | `127.0.0.1`, `8080` | |
| `DATA_DIR` | `./data` | Chats, designs, the library and print queue, AI credentials, the printers with their access codes, and the saved Bambuddy keys |
| `LAN_PRINTERS` | `1` | Set to `0` on a server outside your users' network, such as a hosted one. It then connects to no printer and refuses the printer form |
| `ENGINES_DIR` | `./engines` | The slicer, and the engines for the browser |
| `COHERE_HELPER` | `/opt/speech/cohere` in Docker, unset from source | Path to the native dictation helper. Empty disables server transcription |
| `SOLIDCRAFT` | `solidcraft-cli` | Path to the CAD program |
| `TAILSCALE` | The installed `tailscale` | Path to the Tailscale command, for [use from your phone](#use-it-from-your-phone) |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | API base URL for token access. Use HTTPS or loopback HTTP |
| `OPENAI_MODEL` | `gpt-4.1` | Chat and design with a token |
| `AGENT_MODEL` | `gpt-6.2-sol` | Default ChatGPT conversation model |
| `DESIGNER_MODEL` | `gpt-6.3-astra` | Default ChatGPT design model |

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

`npm run engines` downloads the browser engines and checks each file against [`src/engines.json`](src/engines.json). They aren't part of this repository.

- [Cohere Transcribe 2](https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf), Q8_0, Apache-2.0, with [transcribe.cpp](https://github.com/handy-computer/transcribe.cpp/tree/v0.6.0), MIT. The studio server and Mac app download this model separately.
- [Whisper Base](https://github.com/openai/whisper), multilingual Q5_1 from [whisper.cpp](https://huggingface.co/ggerganov/whisper.cpp), with [whisper.node](https://github.com/mybigday/whisper.node) in a browser worker, MIT
- [SolidCraft](https://github.com/tangency-labs/solidcraft) 0.63.0, MIT or Apache-2.0
- [gantry3d/slicer-engine-wasm](https://github.com/gantry3d/slicer-engine-wasm) 0.2.0, the Bambu Studio slicing engine, AGPL-3.0. It runs unmodified, in its own worker in the browser and its own process on the server, and each local print preview links to its source.

## License

[MIT](LICENSE)
