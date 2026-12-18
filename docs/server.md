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

It also puts the `brozzle` command in `~/.local/bin`, which runs in the studio's container. Run the same command to update. The image follows `main`, so `cd ~/brozzle && docker compose pull && docker compose up -d` updates it too.

The studio keeps its data in the Docker volume `brozzle_data`. Settings go in `~/brozzle/.env` ([Settings](settings.md) lists them); run the installer again after changing it. To use an HTTPS address of your own instead of Tailscale, set `ORIGIN` to it when you run the installer and point your reverse proxy at `http://127.0.0.1:8080`, preserving the Host header and without buffering event streams. `BROZZLE_HTTPS_PORT` picks another Tailscale port than 443, and `BROZZLE_PORT` another local one than 8080.

## Set it up with an agent

An agent with a terminal can do the whole setup with the `brozzle` command, without opening Brozzle's windows. Each command takes `--json` and says what went wrong when it fails. `brozzle status` lists what is left, and which of it needs a person.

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
/Applications/Brozzle.app/Contents/Resources/studio/bin/brozzle install   # puts brozzle in ~/.local/bin
brozzle export --json           # packs this Mac's studio into ~/Downloads/brozzle-studio.tar.gz
brozzle use 'https://homeserver.your-tailnet.ts.net/login#code=…'   # the link brozzle pair showed
brozzle use mac                 # back to this Mac's own studio
brozzle status --json
```

A person still has to:

- sign the computer in to Tailscale and turn on its HTTPS certificates, before the installer runs;
- turn on LAN Only Mode and Developer Mode on the printer, and read its IP address and access code off its screen;
- connect an AI: **Continue with ChatGPT** in the studio and agree in ChatGPT, or enter an API token there.

## Move the studio from your Mac

On the Mac, choose **Studio → Export This Mac’s Studio…** in Brozzle, or run `brozzle export`. It saves `brozzle-studio.tar.gz` with your designs, chats, projects, printers and memories, and your AI sign-in. Copy the file to the other computer and run the installer with it:

```sh
curl -fsSL https://raw.githubusercontent.com/peelar/brozzle/main/server/install.sh | sh -s -- brozzle-studio.tar.gz
```

It moves the studio in only when the studio there has no accounts yet. Where the studio is installed already, `brozzle import brozzle-studio.tar.gz` does the same, and stops the studio meanwhile. Then connect the Mac app to it, below. The Mac keeps its own copy, which you can open again with **Use this Mac**; the two don't sync. Finish or cancel prints waiting for approval before you move.

From source, stop the studio and run `npm run brozzle -- import brozzle-studio.tar.gz` with the same `DATA_DIR`.

## Sign in

A studio moved from the Mac, or a new one, signs in with a link instead of a password. On the computer that runs it:

```sh
brozzle pair
```

From source, run `npm run brozzle -- pair` (or `npm run access -- pair`). It shows a QR code and a link that signs in one device within 10 minutes. On a new studio it also makes the owner's account. Once one device is signed in, **Connect a device** in its sidebar makes more links.

- **Mac app**: choose **Studio → Change Studio…**, or **On a computer that stays on** the first time it opens, and paste the link. **Use this Mac** goes back to the Mac's own studio. In Terminal on the Mac, `brozzle use <link>` and `brozzle use mac` do the same.
- **Phone**: scan the QR code with the camera. Add Brozzle to the home screen from the Share menu, and it opens like an app.
- **Browser**: open the link.

Every device needs Tailscale connected. The address is HTTPS because browsers allow dictation, copying and adding to the home screen only there, so Brozzle doesn't take plain HTTP from the home network.

To give other people their own workspace, use [accounts](#accounts) instead.

## Run it from source

You need:

- Node 24 and `solidcraft-cli` 0.63.0
- a paid ChatGPT plan or an [OpenAI-compatible API token](#connect-an-ai) for built-in chat, or [your own AI client over MCP](agents.md)
- a Bambu Lab X1C, X1, X1E, P1P, P1S, P2S, A1, A1 mini, A2L or H2S to print; designing works without one

```sh
npm ci && (cd web && npm ci && npm run build)
npm run engines   # the slicer, local dictation and SolidCraft's editor for the browser
npm start
```

Open `http://localhost:8080` and [sign in](#sign-in), or run `npm run access -- invite`, choose **Create account** and enter the invitation, which works once within 24 hours. On a computer of its own, set `ORIGIN` to its exact HTTPS origin without a trailing slash, and run `tailscale serve --bg http://127.0.0.1:8080` or your own reverse proxy. Without an HTTPS `ORIGIN`, **Connect a device** sets up Tailscale itself, as on the Mac ([Use it from another device](devices.md)). [Settings](settings.md) lists every setting and its default. Then [connect a printer](printers.md).

## Accounts

Brozzle uses Better Auth with email and a password. Each user gets one workspace. Chats, printer setup, AI credentials, agent keys, drafts, saved designs and queues belong to that workspace. Only invite people you trust with access to the studio host's network and compute resources. Email delivery is optional. Without it, email is a login name and the host provides recovery codes.

- Run `npm run access -- invite` for each additional account. Leave open registration off on shared networks.
- **Settings → Devices** lists sessions and lets you revoke them. **Settings → Account** changes your password. Changing or recovering a password ends all browser sessions. Revoke agent keys separately.
- To recover access, verify the person's identity, run `npm run access -- recover ACCOUNT_EMAIL` on the host and give them the single-use code privately. They choose **Forgot password?** on the login screen.
- Stop the studio before backing up all of `DATA_DIR`. Keep the account database, session secret and workspace folders together and private. Use `npm run access -- workspace ACCOUNT_EMAIL` to find the folder ID.

### Account email

Set up a sending domain with [Cloudflare Email Sending](https://developers.cloudflare.com/email-service/get-started/send-emails/). Workers Free only sends to verified destination addresses. Use Workers Paid to reach other recipients. Set `MAIL_FROM`, `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` on the studio server and restart it. Use a dedicated token with **Email Sending: Edit** on that account. Keep the token out of the web build and source control.

- New users receive an eight-digit code at signup. Enter it under **Verify your email** in **Settings → Account** within 10 minutes. Existing users can select **Send verification code** there. Verification is optional for using the studio.
- After verification, **Forgot password?** sends a single-use recovery code valid for one hour. Select **I have a code** for manual recovery.
- Run `npm run access -- invite ACCOUNT_EMAIL` on the host with the same mail settings and the public HTTPS `ORIGIN`. The invitation code works once within 24 hours. Anyone with the code can redeem it. The command without an address still prints a code locally.

## Connect an AI

Choose **Continue with ChatGPT** in the first chat or in **Settings → Agents**. The first sign-in adds Brozzle to the apps in your ChatGPT account. ChatGPT sends you back to an address on `127.0.0.1`, which reaches Brozzle only when it runs on the computer with your browser. Otherwise that last page can't load: copy its address and paste it into Brozzle. See and limit what Brozzle uses of your plan, or disconnect it, in [ChatGPT's settings](https://chatgpt.com/settings/usage).

OpenAI's [terms for Sign in with ChatGPT](https://openai.com/policies/sign-in-with-chatgpt-terms) allow a plan to be used only from a computer its owner controls, for their own requests. On a server that runs studios for other people, each of them signs in to their own studio, or uses an API token.

Studios that signed in before Brozzle had its own sign-in go through Codex's. They keep working, and **Settings → Agents** asks to sign in again.

With a ChatGPT subscription, choose the models in **Settings → Agents → Models**: **Conversation**, and **Design**, the model that models parts. The host sets their defaults with `AGENT_MODEL` and `DESIGNER_MODEL` ([Settings](settings.md)).

Or choose **Use an API token**, over HTTPS or on localhost. Brozzle shows the model and destination before you submit. **Check and save** sends a short test request that may incur a charge. The studio saves the token on the server, and built-in chat in this workspace uses your API quota.

For another OpenAI-compatible provider, set `OPENAI_BASE_URL` and `OPENAI_MODEL` on the host before starting Brozzle. Use a model with streaming Chat Completions, tool calls and image input. Chat and design use the same API model. Changing the endpoint requires entering a token for that endpoint.

Neither is needed when [your own AI client](agents.md) does the thinking over MCP.

## Dictation

In the web app, **Done** sends the recording to the studio when its Cohere model is ready. Brozzle processes audio in memory, one clip at a time. If the server is busy, unavailable or fails to transcribe, the browser uses multilingual Whisper Base locally (about 60 MB, cached when possible). Dictation needs HTTPS or localhost. For a source install run `npm run engines -- speech` to install Whisper.

The Docker image, for x86-64 and arm64 Linux, runs Cohere on CPU. On startup it checks `DATA_DIR/speech` for the verified model and downloads it from Hugging Face if missing. Allow 3 GB of free disk space for the first download. Set `COHERE_HELPER=` to keep browser audio on the device. Restart after a failed download to retry.
