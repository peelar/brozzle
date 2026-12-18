# Run your own server

The [Mac app](mac-app.md) needs none of this. Run a server to host the studio on another computer, or for several people.

## Run it from source

You need:

- Node 24 and `solidcraft-cli` 0.63.0
- a paid ChatGPT plan or an [OpenAI-compatible API token](#connect-an-ai) for built-in chat, or [your own AI client over MCP](agents.md)
- a Bambu Lab X1C, X1, X1E, P1P, P1S, P2S, A1, A1 mini, A2L or H2S to print; designing works without one

```sh
npm ci && (cd web && npm ci && npm run build)
npm run engines   # the slicer, local dictation and SolidCraft's editor for the browser
npm run access -- invite
npm start
```

Open `http://localhost:8080`, choose **Create account** and enter the invitation. It works once and expires in 24 hours. In Docker, run `docker exec -it brozzle npm run access -- invite` in the running container.

For a remote server set `HOST=0.0.0.0` and `ORIGIN` to the exact public HTTPS origin without a trailing slash. Preserve the Host header at your reverse proxy and disable buffering for event streams. [Settings](settings.md) lists every variable and its default. Then [connect a printer](printers.md).

## Accounts

Brozzle uses Better Auth with email and a password of at least 12 characters. Each user gets one workspace. Chats, printer setup, AI credentials, agent keys, drafts, saved designs and queues belong to that workspace. Only invite people you trust with access to the studio host's network and compute resources. Email delivery is optional. Without it, email is a login name and the host provides recovery codes.

- Run `npm run access -- invite` for each additional account. Leave open registration off on shared networks.
- **Settings → Account** lists sessions and lets you revoke them or change your password. Changing or recovering a password ends all browser sessions. Revoke agent keys separately.
- To recover access, verify the person's identity, run `npm run access -- recover ACCOUNT_EMAIL` on the host and give them the single-use code privately. They choose **Forgot password?** on the login screen.
- Stop the studio before backing up all of `DATA_DIR`. Keep the account database, session secret and workspace folders together and private. Use `npm run access -- workspace ACCOUNT_EMAIL` to find the folder ID.

### Account email

Set up a sending domain with [Cloudflare Email Sending](https://developers.cloudflare.com/email-service/get-started/send-emails/). Workers Free only sends to verified destination addresses. Use Workers Paid to reach other recipients. Set `MAIL_FROM`, `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` on the studio server and restart it. Use a dedicated token with **Email Sending: Edit** on that account. Keep the token out of the web build and source control.

- New users receive an eight-digit code at signup. Enter it in **Settings → Verify your email** within 10 minutes. Existing users can select **Send verification code** there. Verification is optional for using the studio.
- After verification, **Forgot password?** sends a single-use recovery code valid for one hour. Select **I have a code** for manual recovery.
- Run `npm run access -- invite ACCOUNT_EMAIL` on the host with the same mail settings and the public HTTPS `ORIGIN`. The invitation code works once within 24 hours. Anyone with the code can redeem it. The command without an address still prints a code locally.

### Upgrade from the single-user server

Back up the old data first. Workspaces live under `DATA_DIR/workspaces`. The upgrade leaves old files in place and does not adopt previous credentials, queue entries, chats or designs. Export designs you need before upgrading. Finish pending jobs first, then register, reconnect printers and create new agent keys. Global printer and MCP credentials no longer configure the server.

## Connect an AI

Choose **Continue with ChatGPT** in the first chat or in **Settings → Agents**. The first sign-in adds Brozzle to the apps in your ChatGPT account. ChatGPT sends you back to an address on `127.0.0.1`, which reaches Brozzle only when it runs on the computer with your browser. Otherwise that last page can't load: copy its address and paste it into Brozzle. See and limit what Brozzle uses of your plan, or disconnect it, in [ChatGPT's settings](https://chatgpt.com/settings/usage).

OpenAI's [terms for Sign in with ChatGPT](https://openai.com/policies/sign-in-with-chatgpt-terms) allow a plan to be used only from a computer its owner controls, for their own requests. On a server that runs studios for other people, each of them signs in to their own studio, or uses an API token.

Studios that signed in before Brozzle had its own sign-in go through Codex's. They keep working, and **Settings → Agents** asks to sign in again.

With a ChatGPT subscription, choose the models in **Settings → Agents → Models**. **Conversation** defaults to GPT-6.2 Sol unless the host sets `AGENT_MODEL`. **Design**, the model that models parts, defaults to GPT-6.3 Astra unless the host sets `DESIGNER_MODEL`.

Or choose **Use an API token**, over HTTPS or on localhost. Brozzle shows the model and destination before you submit. **Check and save** sends a short test request that may incur a charge. The studio saves the token on the server, and built-in chat in this workspace uses your API quota.

For another OpenAI-compatible provider, set `OPENAI_BASE_URL` and `OPENAI_MODEL` on the host before starting Brozzle. Use a model with streaming Chat Completions, tool calls and image input. Chat and design use the same API model. Changing the endpoint requires entering a token for that endpoint.

Neither is needed when [your own AI client](agents.md) does the thinking over MCP.

## Dictation

In the web app, **Done** sends the recording to the studio when its Cohere model is ready. Brozzle processes audio in memory, one clip at a time. If the server is busy, unavailable or fails to transcribe, the browser uses multilingual Whisper Base locally (about 60 MB, cached when possible). Dictation needs HTTPS or localhost. For a source install run `npm run engines -- speech` to install Whisper.

The Docker image, for x86-64 and arm64 Linux, runs Cohere on CPU. On startup it checks `DATA_DIR/speech` for the verified model and downloads it from Hugging Face if missing. Allow 3 GB of free disk space for the first download. Set `COHERE_HELPER=` to keep browser audio on the device. Restart after a failed download to retry.
