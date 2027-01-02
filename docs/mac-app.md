# The Mac app

## Install

On an Apple silicon Mac, run this in Terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/peelar/brozzle/main/desktop/install.sh | sh
```

It downloads the latest release, checks its checksum and signature, puts `Brozzle.app` in Applications and opens it. Run it again to reinstall. The app includes Node, SolidCraft, the slicer and a local Brozzle server.

The app is ad-hoc signed, not notarized by Apple. macOS checks only apps downloaded through a browser, so the installer avoids its warning. If you [download the ZIP](https://github.com/peelar/brozzle/releases/latest/download/brozzle-macos-arm64.zip) instead, macOS says it can't verify Brozzle. Choose **Done**, then **Open Anyway** under **System Settings → Privacy & Security**.

## First steps

1. Open Brozzle and choose where the studio runs: **Use this Mac**, or [a computer that stays on](server.md), which keeps printing while the Mac is closed. There is no account to create. Sign in with ChatGPT or choose [another provider, including Claude Code](server.md#connect-an-ai), then set up a printer or skip it. You can also open a design instead.
2. You can save designs, download an STL for your own slicer or export G-code from **Printing → New print**. To print directly from Brozzle, [add a Bambu printer](printers.md#connect-a-printer) in the first run or under **Settings → Printer**. You still approve each print.
3. Choose **Studio → Open Page in Browser** to work in a browser on the same Mac. To use a phone or another computer, see [Use it from another device](devices.md).

## Connect Claude Desktop

Keep Brozzle open with **Use this Mac**. Claude Desktop runs the conversation, so you don't need a second AI connection in Brozzle. Tool results, including design previews, go to Claude. The extension only connects to a studio on the same computer.

1. In Brozzle, open **Settings → MCP → Set up Claude Desktop** and choose **Download brozzle.mcpb**. The [latest Mac release](https://github.com/peelar/brozzle/releases/latest/download/brozzle.mcpb) also includes the extension. If you're connected to a remote studio, switch to **Use this Mac** first. That opens a separate studio, not your remote designs.
2. Choose an expiry and **Create key**. Design access is included. Allow projects or printer access only if you want those extra tools. **Test connection** checks the key against Brozzle, not the installation in Claude.
3. Double-click `brozzle.mcpb`, review the extension in Claude Desktop and install it. Use **Copy URL** and **Copy key** to fill in **Local MCP URL** and **Brozzle MCP key** in the extension settings, never in chat. Save before choosing **Done** in Brozzle. The key is shown only once.
4. Ask Claude to list your Brozzle designs. If the connection fails, check that Brozzle is running and the URL and key are current. To disconnect it, choose **Settings → MCP → Agent keys → Revoke** next to Claude Desktop.

Only you can start a print on its approval card in Brozzle. To use a Claude 3D Build, download the model and open it in Brozzle first. The extension doesn't read your files or fetch artifacts from Claude.

To build the extension from the repository root, run `bun run --cwd web build`. The file is `web/dist/brozzle.mcpb`.

## Where it keeps things

The app keeps its studio under `~/Library/Application Support/Brozzle/studio`. It listens on the Mac's loopback interface and remembers its port when available. **Open Page in Browser** signs that browser in with a code that works once. **Settings → Devices** signs it out again. Keep Brozzle running while using it from a browser. Quitting stops the server. It does not stop a physical print already underway.

**Studio → Change Studio…** switches between **Use this Mac** and a [studio on another computer](server.md): paste its HTTPS address or a sign-in link from it. Switching keeps each studio's data separate. **Settings → Devices** shows which one the app uses and the devices signed in to it, and its **Change studio…** opens the same choice. **Studio → Export This Mac’s Studio…** packs this Mac's studio into one file that [the other computer moves in](server.md#move-the-studio-from-your-mac).

The app comes with the `brozzle` command, which does the same from a terminal: `brozzle use`, `brozzle export` and `brozzle status`. The first time the app opens, it puts the command in `~/.local/bin` and that folder on PATH in `~/.zprofile`, unless another `brozzle` is on PATH already. It does that only once, so a command you remove stays removed; `/Applications/Brozzle.app/Contents/Resources/studio/bin/brozzle install` puts it back. [Set it up with an agent](server.md#set-it-up-with-an-agent) lists the commands.

## Dictation

Brozzle Desktop keeps audio on the Mac and defaults to **Cohere Transcribe 2**. The first dictation offers to download it from Hugging Face. The app verifies the model before use and caches it in `~/Library/Caches/Brozzle`. It loads the model when a recording starts, transcribes each part at a pause while you still talk, and keeps the model loaded for 10 minutes after the last recording. Choose **Studio → Cohere Transcribe 2…** to switch models or retry a download. The app uses Whisper during the download and if native transcription fails.

## Updates

Put `Brozzle.app` in `/Applications` or `~/Applications`, a folder where your user can replace the app. A copy running from Downloads or a development checkout leaves background updates off.

Stable is the default. Choose **Brozzle → Release Channel…** or **Settings → Devices → This Mac → Release channel…** to try Nightly builds. Switching back keeps the installed version until Stable catches up. The choice applies to this Mac. A [separate studio](server.md#update-the-studio) follows its own channel.

Brozzle installs a per-user launchd agent at `~/Library/LaunchAgents/io.github.peelar.brozzle.updater.plist`. It checks GitHub for updates at login and hourly. While Brozzle runs, it stages the download under `~/Library/Application Support/Brozzle/updates`. A newer release replaces one that is still waiting. Save your changes and choose **Restart for v…** when ready. If Brozzle is closed at the next check, the agent replaces it without opening it. The studio data directory stays in place.

Use **Brozzle → Check for Updates…** to check immediately. Turn off **Brozzle → Automatically Check for Updates** to remove the background agent, including before uninstalling. With automatic checks off, the manual command opens the GitHub release page.

The updater checks the ZIP size and SHA-256 digest published by GitHub, validates the bundle ID, version, architecture and macOS code signature, and swaps the bundles atomically. Distribution trusts the GitHub repository and release metadata. The ad-hoc signature checks integrity and does not establish an Apple-verified publisher identity.
