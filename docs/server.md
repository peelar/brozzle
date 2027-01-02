# Run the studio on another computer

The [Mac app](mac-app.md) runs the studio on the Mac by itself, so printing stops when the Mac sleeps or Brozzle quits. To keep printing with the Mac closed, run the studio on a computer that stays on, such as a home server, mini PC or NAS, and connect the Mac app, phones and browsers to it.

Brozzle talks to Bambu printers over the local network, so that computer has to be on the printers' network, or reach it through a VPN.

## Install it with one command

You need a Linux computer, x86-64 or arm64 (such as a Raspberry Pi 5 with 8 GB), with:

- [Docker](https://docs.docker.com/engine/install/) and its Compose plugin
- [Tailscale](https://tailscale.com/download), signed in to the same account as your phone and Mac, with [HTTPS certificates](https://tailscale.com/kb/1153/enabling-https) turned on

Then run:

```sh
curl -fsSL https://raw.githubusercontent.com/peelar/brozzle/main/server/install.sh | sh
```

It puts `compose.yml` and `.env` in `~/brozzle`, starts the studio, and has Tailscale give it an HTTPS address such as `https://homeserver.your-tailnet.ts.net`. Docker starts it again at boot and after a crash. At the end it shows a QR code and a [sign-in link](#sign-in).

It also puts the `brozzle` command in `~/.local/bin`, which runs in the studio's container.

Leave at least 512 MB of memory free for designing. With less than 256 MB free, SolidCraft no longer measures how far parts are from each other, and Linux may end it in the middle of a change. `free -m` shows what is available.

The studio keeps its data in the Docker volume `brozzle_data`. Settings go in `~/brozzle/.env` ([Settings](settings.md) lists them); run the installer again after changing it. To use an HTTPS address of your own instead of Tailscale, set `ORIGIN` to it when you run the installer and point your reverse proxy at `http://127.0.0.1:8080`, preserving the Host header and without buffering event streams. `BROZZLE_HTTPS_PORT` picks another Tailscale port than 443, and `BROZZLE_PORT` another local one than 8080.

## Update the studio

Docker follows **Stable** by default through the `:main` tag. To try new changes before the next stable release, put `BROZZLE_CHANNEL=nightly` in `~/brozzle/.env` and rerun the installer above. To switch back, remove that line and rerun it. This updates the studio for every connected device. The Mac app has its own update channel.

To pick up a newer build on the selected channel, rerun the installer or use Docker Compose.

```sh
cd ~/brozzle
docker compose pull
docker compose up -d
```

If you have set `BROZZLE_IMAGE` in `.env`, that image takes precedence over the channel.

## PostHog diagnostics

Diagnostics are off by default. To opt in, use a dedicated Brozzle project in PostHog Cloud. Put its project token (`phc_`, not a personal API key) in `POSTHOG_PROJECT_TOKEN` and its region (`us` or `eu`) in `POSTHOG_REGION` in `~/brozzle/.env`, then run `docker compose up -d --force-recreate brozzle` from that folder. Remove either setting and recreate the container to turn it off. From source, set or unset those variables in the studio's environment and restart it. The studio only needs outbound HTTPS to `us.i.posthog.com` or `eu.i.posthog.com`; it stays private on Tailscale.

In **PostHog → Logs**, filter to service `brozzle` and look for these messages:

| Message | What it records |
|---|---|
| `chatgpt.sign_in` | A sign-in link is ready, a pasted callback was accepted or rejected, or the attempt finished. Filter on `attempt_id` to see the stages of one attempt; a submission with no active attempt has no ID. `callback_accepted` means the studio received the address, so check the terminal `outcome` to see if ChatGPT connected. |
| `mobile.connectivity` | Pairing responses, failed Devices and live-stream requests that reach the studio, and foreground live-stream outages that recover on the same page. Filter on `stage`, then look at `status` or `duration_ms`. |

Brozzle sends only these structured records, with timings, fixed outcomes, HTTP status codes, a random ID per ChatGPT attempt, and the build revision when available. It sends no raw logs, browser replay, emails, session IDs, callback addresses, tokens, user agents, or private network addresses. Exports are best effort: a slow or unavailable PostHog does not hold up sign-in or the studio. The name check for mobile browsers can miss tablets presenting as desktop browsers.

An offline phone cannot report until it reconnects. If it reloads, goes into the background, or never comes back, there may be no recovery record. For uptime and tailnet reachability, run an independent `/api/health` probe from a device that can reach the studio over Tailscale.

## Set it up with an agent

Use `brozzle` from a terminal to check setup, pair devices, connect printers and move a studio. Commands take `--json` for scripting. `brozzle status` lists what is left and what needs a person. An agent that designs and slices parts uses [MCP](agents.md) instead.

The Docker installer and the Mac app provide `brozzle`. On Docker, the studio container must be running to use commands like `status`; `import` manages stopping and starting it. From source, run `bun run brozzle -- <command>` with the same `DATA_DIR`, `PORT` and `ORIGIN` as the studio.

On the computer that stays on:

```sh
curl -fsSL https://raw.githubusercontent.com/peelar/brozzle/main/server/install.sh | sh -s -- brozzle-studio.tar.gz   # without the file for a new studio
brozzle status --json
brozzle pair --json             # a sign-in link for the Mac app, a phone or a browser
brozzle printer add --host 192.168.1.40 --code 12345678 --name Workshop --json
brozzle printer list --json
```

On the Mac, with Brozzle installed:

```sh
open -a Brozzle                 # the first launch puts brozzle on PATH; open a new terminal after it
brozzle export --json           # packs this Mac's studio into ~/Downloads/brozzle-studio.tar.gz
brozzle use 'https://homeserver.your-tailnet.ts.net/login#code=…'   # the link brozzle pair showed
brozzle use mac                 # back to this Mac's own studio
brozzle pair --json             # a link for the studio the app uses, while the app is open and signed in
brozzle status --json
```

A person still has to:

- sign the computer in to Tailscale and turn on its HTTPS certificates, before the installer runs;
- turn on LAN Only Mode and Developer Mode on the printer, and read its IP address and access code off its screen;
- connect a provider to use built-in chat, or create a key in **Settings → MCP** to use an external agent without connecting a provider.

## Move the studio from your Mac

On the Mac, choose **Studio → Export This Mac’s Studio…** in Brozzle, or run `brozzle export`. It saves `brozzle-studio.tar.gz` with your designs, chats, projects, printers and memories, and your AI sign-in. Copy the file to the other computer and run the installer with it:

```sh
curl -fsSL https://raw.githubusercontent.com/peelar/brozzle/main/server/install.sh | sh -s -- brozzle-studio.tar.gz
```

It moves the studio in only when the studio there has no accounts yet. Where the studio is installed already, `brozzle import brozzle-studio.tar.gz` does the same, and stops the studio meanwhile. Then connect the Mac app to it, below. The Mac keeps its own copy, which you can open again with **Use this Mac**; the two don't sync. Finish or cancel prints waiting for approval before you move.

From source, stop the studio and run `bun run brozzle -- import brozzle-studio.tar.gz` with the same `DATA_DIR`.

## Sign in

Brozzle has no passwords. Each device signs in once with a link, as in [t3code](https://github.com/pingdotgg/t3code), and stays signed in while it is used. On the computer that runs the studio:

```sh
brozzle pair
```

From source, run `bun run brozzle -- pair` (or `bun run access -- pair`). It shows a QR code and a link that signs in one device within 10 minutes. Once one device is signed in, **Connect a device** in its sidebar makes more links. So does `brozzle pair` on a Mac whose Brozzle app is signed in to the studio: the app makes the link, and the command shows it.

- **Mac app**: choose **Studio → Change Studio…**, or **On a computer that stays on** the first time it opens, and paste the link. **Use this Mac** goes back to the Mac's own studio. In Terminal on the Mac, `brozzle use <link>` and `brozzle use mac` do the same.
- **Phone**: scan the QR code with the camera. Add Brozzle to the home screen from the Share menu, and it opens like an app.
- **Browser**: open the link.

Every device needs Tailscale connected. The address is HTTPS because browsers allow dictation, copying and adding to the home screen only there, so Brozzle doesn't take plain HTTP from the home network.

## Run it from source

You need:

- Bun 1.5+, Node 24 and `solidcraft-cli` 0.63.0
- a paid ChatGPT plan or an [OpenAI-compatible API token](#connect-an-ai) for built-in chat, or [your own AI client over MCP](agents.md)
- a Bambu Lab X1C, X1, X1E, P1P, P1S, P2S, A1, A1 mini, A2L or H2S to print; designing works without one

```sh
bun install --frozen-lockfile && bun run --cwd web build
bun run engines   # the slicer, local dictation and SolidCraft's editor for the browser
bun run start
```

Open the link from `bun run brozzle -- pair` ([Sign in](#sign-in)). On a computer of its own, set `ORIGIN` to its exact HTTPS origin without a trailing slash, and run `tailscale serve --bg http://127.0.0.1:8080` or your own reverse proxy. Without an HTTPS `ORIGIN`, **Connect a device** sets up Tailscale itself, as on the Mac ([Use it from another device](devices.md)). [Settings](settings.md) lists every setting and its default. Then [connect a printer](printers.md).

## Devices and backups

A studio has one owner, and every device signs in as them. **Settings → Devices** lists the signed-in devices and signs any of them out at once. A device unused for 30 days signs out by itself. Agent keys are separate: revoke them under **Settings → MCP**.

A studio that had email and password accounts keeps the first one, whoever set the studio up, with its designs, chats, printers, memories and AI sign-in. Its signed-in devices stay signed in. Other accounts no longer sign in, their share links stop working, and their folders under `DATA_DIR/workspaces` stay as they were.

A deleted project or design can be restored for 30 days, from **Recently deleted** below the projects. Its files wait in the workspace folder's `deleted` until then. The studio removes them within an hour after that, or when it next starts.

Stop the studio before backing up all of `DATA_DIR`. Keep the account database, session secret and workspace folders together and private.

## Connect an AI

In **Settings → Agents**, connect **ChatGPT**, **Grok**, **Claude Code**, **OpenRouter**, **OpenCode Zen**, or any combination. Choose **Other** for an OpenAI API key or another OpenAI-compatible endpoint.

Choose **Connect** next to **Claude Code**. Brozzle checks for Claude Code and its sign-in on the studio you’re connected to, even if you opened it in the Mac app. If you’re already signed in, choose **Connect** once more. If the studio can’t find Claude Code, **Install Claude Code** downloads and verifies the official CLI from Anthropic. Nothing downloads until you choose that button. While Claude Code is connected, the studio then keeps that copy on Anthropic’s newest release. It looks when it starts and every six hours, and each update downloads about 340 MB. A copy you installed another way stays as it is.

Then choose **Open Claude** and sign in. On the studio’s own computer, Brozzle connects when Claude is done. From a phone or another computer, Claude shows a one-time code: copy it, come back and paste it. A sign-in waits ten minutes, also if you leave the page. **Other ways to sign in** has Anthropic Console and single sign-on. You can then choose Fable, Opus, Sonnet or Haiku in a chat or set the **Default** under **Models**. The version next to each name is the one your installed Claude Code uses, and it can change when Claude Code updates. Fable shows only when your account has it. Model availability and billing follow your Claude account.

The studio runs Claude Code’s own `claude auth login`. Brozzle shows its link and passes your code to it, over HTTPS or on localhost only. Claude Code exchanges the code and keeps the sign-in; Brozzle never saves or logs either. Anthropic’s [rules for third-party apps](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use) don’t say whether passing on the code is allowed. To avoid it, run `claude auth login` as the studio user, or `docker exec -it brozzle claude auth login` on the Docker host. Then choose **I’ve signed in there** under **Other ways to sign in**.

Pair only your own devices. Each has its own studio session, and every paired device can use the Claude sign-in on the studio. That sign-in stays on the studio when you remove a device or disconnect Claude Code in Brozzle. To remove the Claude sign-in itself, run `claude auth logout` as the studio user (inside the container for Docker).

If you installed Claude Code from a terminal and the check can’t find it, check as the user running the studio. Brozzle looks in `~/.local/bin`, `/opt/homebrew/bin`, `/usr/local/bin` and the studio’s `PATH`. A terminal may have different paths. To install it yourself, follow the [official instructions](https://code.claude.com/docs/en/setup) as the studio user.

The Docker image doesn’t ship Claude Code. Run [the installer](#install-it-with-one-command) again on an existing Docker studio to add the `studio-home` named volume at `/home/node` before installing the CLI. If you write your own Compose file, add that mount yourself. The volume holds the CLI and its sign-in across container replacements, separately from `/data`. Studio exports don’t include it; sign in again when moving to a new studio.

Claude Code receives the chat’s text history, its newest 20 photos, text references and studio tool results. Brozzle keeps the conversation and gives the CLI only Brozzle’s tools. To edit an existing CAD file, import it into Designs first. Claude Code designs directly in chat, without a separate Design or Fallback model. It asks on the same cards as other models, offers next steps, and can come back to a chat later or notify you. A question ends its turn, so nothing runs while it waits for your answer. Only you can start a print. It can’t check the [print watcher](printers.md#the-print-watcher)’s pictures, so that needs another connected provider.

Choose **Continue with ChatGPT** in the first chat or in **Settings → Agents**. The first sign-in adds Brozzle to the apps in your ChatGPT account. ChatGPT sends you back to an address on `127.0.0.1`, which reaches Brozzle only when it runs on the computer with your browser. Otherwise that last page can't load: copy its full address, paste it into Brozzle and select **Finish sign-in**. Wait for **ChatGPT connected** before continuing. See and limit what Brozzle uses of your plan, or disconnect it, in [ChatGPT's settings](https://chatgpt.com/settings/usage).

OpenAI's [terms for Sign in with ChatGPT](https://openai.com/policies/sign-in-with-chatgpt-terms) allow a plan to be used only from a computer its owner controls, for their own requests. On a server that runs studios for other people, each of them signs in to their own studio, or uses an API key.

Studios that signed in before Brozzle had its own sign-in go through Codex's. They keep working, and **Settings → Agents** asks to sign in again.

For **Grok**, choose **Continue with Grok**, then **Open Grok**. Sign in with the account that has your SuperGrok, X Premium or X Subscription plan, and allow access if the page shows the same code as Brozzle. This works from any device, and Brozzle connects by itself. A sign-in waits 15 minutes, also if you leave the page. Brozzle isn’t registered with xAI as an app of its own: it uses the sign-in of [pi](https://github.com/earendil-works/pi), the library it runs models with, so xAI’s page may show another name. Chats then use xAI’s API on your plan. **Disconnect** deletes the sign-in from the studio. An `XAI_API_KEY` on the host is never used.

Or add an **OpenAI API** key, over HTTPS or on localhost. Brozzle shows the model and destination before you submit. **Check and save** sends a short test request that may incur a charge. The studio saves the key on the server.

A key for OpenAI goes to its Responses API. For another OpenAI-compatible provider, set `OPENAI_BASE_URL` and `OPENAI_MODEL` on the host before starting Brozzle; Brozzle talks to it over Chat Completions. Use a model with streaming, tool calls and image input. Brozzle asks the provider which models the key can use and lists them next to `OPENAI_MODEL`; for OpenAI only its chat models. Effort is offered for the models Brozzle knows reason, such as OpenAI's GPT-5 and later; another provider's models run at their own default. Changing the endpoint requires entering a key for that endpoint.

For **OpenRouter** or **OpenCode Zen**, select the provider in the list and enter an [OpenRouter key](https://openrouter.ai/settings/keys) or [OpenCode Console key](https://opencode.ai/console/models). Zen needs Models read permission to list models and inference access to use them. **Check and save** reads the catalog without running a model. Model usage is billed separately from ChatGPT.

Brozzle lists supported chat models with tools from your account, marks models that don’t take images as **Text only**, and leaves reasoning at the provider’s default for OpenRouter. The print watcher uses the **Default** model, or another model that takes images when that one can’t.

If `OPENAI_BASE_URL` already points to OpenRouter, the **OpenAI compatible** connection still uses its saved key, model picks and billing route. Adding the **OpenRouter** connection does not move anything, and disconnecting it does not touch the compatible key. To move over, connect **OpenRouter** and choose its models before changing or removing the compatible slot.

With ChatGPT, Grok or an OpenAI API key, chats search the web when a real part is involved, such as the size of a display or a screw, and link their sources in the answer. OpenAI or xAI runs the search; a workspace whose admin turned it off goes on without. With a key for another provider they can't search, and say so. The host turns search off with `WEB_SEARCH=0`.

When a studio chat saves a CAD design, Brozzle asks the chat model to compare six views and measurements with your recent requests and up to three reference images. This separate call has no tools and counts toward model usage. A clear mismatch keeps the draft open for correction. If it’s still there on the fourth try, the version is saved with a warning that says what is not met. **Design checks** shows **Uncertain** when the review is inconclusive, unavailable or the model takes only text.

Manual saves and [external MCP clients](agents.md) need no model connection in Brozzle.

### Models, effort and fallback

Once at least one provider is connected, **Settings → Agents → Models** lists the models from every connected provider. Choose the **Default** model and effort that chats start with, and an optional **Fallback** model and effort. The model you chat with also models your parts, so choose one that designs well. Effort is how long a model reasons before it answers, from **None** to **Max**, and only models Brozzle can set offer it. Until you choose, chats run `AGENT_MODEL` at medium effort on ChatGPT, or `OPENAI_MODEL` with the OpenAI-compatible key ([Settings](settings.md)). With only Grok connected, they start with Grok 4.7. If only OpenRouter is connected, they start with the first eligible model by name.

Brozzle used to have a separate **Design** model. A studio from then starts its chats with that one instead of its **Conversation** model, unless that was Claude Code. A model you picked in a chat stays.

With only Zen connected, chats start with GPT-6 Luna when available, otherwise the first supported model by name. Connecting a provider never sets it as a fallback. When you choose a **Fallback** model and the primary model runs out of tokens or hits its usage or quota limit, Brozzle switches to the fallback automatically, including across providers.

To change them for one chat, choose the model and effort in its message box, such as **GPT-6.2 Sol · Low**. That chat keeps them from its next message on. Every other chat, including those an MCP client starts, follows the defaults. The message box shows no choice when only one model that doesn't reason is available.

A new chat's model also names it, from its first message and at low effort, while it answers. Until then the title is the start of that message. If no name comes, the studio tries four more times within about an hour, also after a restart, and again when you next write in the chat. Each failure is a line in the studio's log that starts with `Couldn't name chat`.

### A race between models

Ask for a race at any time, such as “let three models have a go”. It needs two models that take images. With more than one provider connected, the agent may also offer one, once per chat, when you have seen its design and aren’t happy with the idea. The card names the models it proposes. Swap them, leave one out or add one, up to four, then press **Start the race**. Nothing starts without that press, since every model uses your plan or key.

Each model makes its own design at the same time, from a copy of the chat. You see all of them grow side by side, and the one you choose in 3D. **Stop** ends the race and keeps what was saved. **Pick this one** stops the rest and goes on with that design in the chat; you can pick another later. The other designs stay in the project, named after their model, until you delete them. Claude Code’s models can race too.

## Dictation

In the web app, starting a recording asks the studio to load its Cohere model. The studio transcribes each part of the recording at a pause, while you still talk, so only the last part is left after **Done**. If a part fails, the page sends the whole recording. The model stays loaded for 10 minutes after the last recording, and the box says where the text comes from. Brozzle processes audio in memory, one clip at a time; a second recording waits for the first. If the studio has no model ready or fails to transcribe, the browser uses multilingual Whisper Base locally (about 60 MB, cached when possible), which takes several times longer. Dictation needs HTTPS or localhost.

A phone or computer whose browser supports WebGPU with 16-bit floats can transcribe by itself. The microphone in the message box offers it until you answer, and **Settings → Devices → Dictation on this device** always does. It downloads Cohere Transcribe 2 Nano once (272 MB), and the studio transcribes until that is done. The studio fetches the model from Hugging Face and GitHub when the first device asks, checks it, and keeps it in `DATA_DIR/speech/nano`. After that the audio stays on the device, and the model loads when a chat opens. If it can't load, the studio transcribes. **Use the studio instead** in the same place deletes the model from the device. On iPhone, download it in Brozzle on the Home Screen: Safari keeps its own copy and may delete it after a week without a visit. Nano makes more mistakes in some languages than the studio's model, such as Polish.

For a source install run `bun run engines -- speech` to install Whisper.

The Docker image, for x86-64 and arm64 Linux, runs Cohere on CPU. On startup it checks `DATA_DIR/speech` for the model and downloads and verifies it from Hugging Face if missing. Allow 2 GB of free disk space for the first download. A studio that has the larger model of earlier versions uses it until the download is done, then deletes it. Set `COHERE_HELPER=` to keep browser audio on the device. Restart after a failed download to retry.
