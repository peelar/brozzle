# Printers

## Connect a printer

1. On the printer's screen, in its network settings, turn on LAN Only Mode and then [Developer Mode](https://wiki.bambulab.com/en/knowledge-sharing/enable-developer-mode). Without both, the printer takes no prints from brozzle. Bambu's cloud and the Bambu Handy app don't reach the printer any more then.
2. Put a memory card or USB stick into the printer if it has none. Prints are sent there, and stay there.
3. Open **Settings → Printer** over HTTPS or on localhost and choose **Connect printer**. Enter the private IPv4 address and eight-character access code shown on the printer, optionally give it a name, and choose **Check and save**. The server checks its certificate and reads its status before saving. This does not start a print.
4. Repeat for more printers, or to update a printer's address or access code. The serial number identifies an existing printer. Give it a fixed address in your router.

On a [server](server.md), `brozzle printer add --host IP --code ACCESS_CODE` does the same on the host, without asking. `brozzle printer list` shows the printers and `brozzle printer remove ID` forgets one. From source, `bun run connect` asks for the same, and in Docker `docker exec -it brozzle brozzle printer add --host IP --code ACCESS_CODE`.

brozzle needs the ports 8883, 990 and, for the camera of a P1 or A1, 6000 of the printer, and the ones it opens for an upload. It only talks to a device with a certificate from Bambu Lab for that printer's serial number.

It can't print on printers with two nozzles. Only a P1 or A1 sends camera pictures.

### Print in color

A design with colors, in stripes or on separate parts, prints in them from the spools in an AMS. When you slice it for a printer, brozzle picks the loaded spool that looks most like each color, and you can pick another. All spools are of one material. The approval card lists every spool, and brozzle checks each one again right before the start: when one changed, it asks you again.

At each change the printer cleans its nozzle on a waste tower next to the part, which costs time and filament. The slice says how much. When the tower doesn't fit on the plate, brozzle says so and slices nothing. For stripes in 0.2 mm layers it needs about 45 mm of the plate next to the part, on one side, and more for thinner layers or several colors at one height.

Stripes one above the other need one change each. Colors side by side at one height, such as letters set into a sign, need changes in every layer: a small block in four colors took three hours and 37 g instead of 13 minutes and 4 g. Raised letters on a flat plate need only one.

Printing in color is new and was tested with the real slicer and simulated printers only, so stay near the printer for your first color print.

### Print another brand's filament

**New print** offers the slicer's filament profiles for the printer: Bambu Lab's, generic ones, and those of brands such as eSUN, Overture, Polymaker and SUNLU. Bambu Lab is the default. In **Settings → Printer → Filament profiles**, choose a default for each material. Printers of the same model and nozzle size share these defaults across the studio. Picking another profile in **New print** changes only that print. In the chat, name the filament.

If your filament is missing, download a Bambu Studio profile for your printer, for example from [eSUN](https://www.esun3d.com/parameters-download/) or [Polymaker](https://presets.polymaker.com/), and choose **Import** in **Filament profiles** to add the `.json` or `.zip` file. New print and the agent offer it from then on, also when it is for a material New print has no button for otherwise, such as ASA.

brozzle takes the temperatures, speeds, cooling and flow from the file. It leaves out G-code, which would reach the printer as it is, and uses that of the slicer's own profile for the material. Like printing in color, this was tested with the real slicer and simulated printers only, so stay near the printer for the first print with an added profile. Process profiles in the file are left out too. A preview sliced in the browser uses Bambu Lab's profiles only.

### Test printer control

In **Settings → Printer** or **Printing**, choose **Test printer control** while the printer is idle. Brozzle reads the external spool settings and sends the same values back once. This writes to the printer. It does not start a print or move the toolhead. If the printer doesn't report enough information, Brozzle skips the write.

A successful reply confirms the printer accepted that command. If it blocks local commands, check **LAN Only Mode** and **Developer Mode** on the printer. If the result is inconclusive, check those settings directly. A successful connection alone can't confirm them.

### The printer is idle after approval

Check the printer's screen and build plate before trying again. A connection lets brozzle read the printer's status and upload a file even when the printer blocks the command to start it. Some printers don't report whether Developer Mode is on.

In the printer's network settings, turn on **LAN Only Mode** first, then [**Developer Mode**](https://wiki.bambulab.com/en/knowledge-sharing/enable-developer-mode). If the printer shows an error, resolve it before approving another print.

- **Refused** — the job stays in the queue. Approve it again when the printer is ready.
- **Not known** — brozzle couldn't confirm the start and won't send the job again. Only if you're sure it didn't print, queue the file again and approve it.

### Pause a print partway through

Ask for a pause where you want to do something at the printer by hand: load another colour for lettering, put in a magnet or a nut before it is covered, or look at the part. Say where as a layer, a height, a time ("after about 2 hours", "at 18:30") or a feature of the model, and what it is for. The agent slices the pause into the file the way Bambu Studio's **Add pause** does, with the printer's own pause command, and the approval card says where it pauses, about when, and what for. For a print that already runs, it can schedule a pause instead: the Printing page shows it, with a way to cancel it, and it pauses once when the printer starts that layer, so that layer has begun when it stops. Either way the printer waits until you have done it and choose **Resume**, on the printer or the Printing page, and devices with [notifications](devices.md#notifications) on hear of it, with what the pause is for. brozzle never resumes or starts a print by itself.

Times you say and read in the chat, such as "at 18:30", are on the clock of the device you chat from, which the app sends with each message. Only an agent without one, such as an MCP client, gets the server's time zone. A Docker container is on UTC unless you set `TZ`, such as `TZ=Europe/Berlin`.

### Live camera

For a P1 or A1 connected directly, **Printing** shows what the camera sees while it prints, and the approval card shows the plate before you approve, so you can check that it is clear. The picture changes about once a second while it is on the screen, and brozzle stops asking the camera for it when you scroll away, switch apps or lock the phone. Everyone watching, the print watcher and the photo at a print's end share one picture a second, so more viewers don't load the printer more.

## Print history

In LAN Only Mode, Bambu's cloud no longer keeps your prints, so brozzle does. Every print that ends on a printer connected directly shows in **Printing → Done**, wherever it was started: its name, printer, start, end, how long it took, and whether it finished, was cancelled or failed with the printer's error. A P1 or A1 also gets one camera photo of the plate when the print ends. Open a print to see it larger, mark how it turned out and add a note. For a print of a file brozzle sliced, **Reprint** queues that file again and opens its approval card; nothing prints until you approve it there. With memories on, the agent finds these prints and your notes too, and sees the photo when it troubleshoots one, whatever started it.

brozzle learns of a print from the status the printer reports, and only records prints it saw running: one that starts and ends while brozzle is off isn't kept. The filament used is known only for files brozzle sliced. For this, brozzle only reads the printer's status and camera, and sends it no command.

### Parts in use and fit tests

When you record the outcome of a completed print tied to a saved version, tick **I’m using this print** to keep track of the copy you have. Edit the outcome to clear it when you retire the part. With memories on, the agent can check a replacement against that version even after you revise the design.

Ask for a fit test to try three sizes of the same feature. Keep the samples in order beside the A/B/C index when you lift them off the bed. Choose the print you tried and the sample that fits, then review the change before saving a new version. **None worked** records a miss without changing the model.

The agent can suggest a size after at least three distinct completed tests agree on the same measurement for the same feature and setup. A conflicting result or a miss withholds the suggestion. You can record a test printed elsewhere. Only jobs matched to the actual samples with verified filament count toward calibration.

## Models from MakerWorld

Download the model on MakerWorld yourself, then attach the file in the chat or open it with **New design → Open a file**. brozzle doesn't download from MakerWorld, because its [terms](https://makerworld.com/en/user-agreement) forbid automated programs and AI services from doing so.

## Why an agent can't start your printer

A chat model that can heat a nozzle by mistake is a bad idea, so the limit isn't in the prompt. The agent has no tool that starts a print. It can slice, queue, and put up a card. Only the code behind the button on that card starts a print: for the one job on the card, only if the file, the printer and the spool are still the ones you saw, and once, even if the server crashes in between. When it isn't clear whether the printer took a job, brozzle asks you to look and doesn't send it again.

The printers' access codes are held by the server. The setup form sends the code to your server once. The server never returns stored codes to the browser or agent. The server itself has them and could start a print, so whoever can change its code or read its data can too.

## The print watcher

While a P1 or A1 connected directly prints, the studio shows its camera to your AI: every minute during the first two layers, where most prints fail, then every 5 minutes. When the AI sees spaghetti, a part that came loose or a blob on the nozzle, you get a [notification](devices.md#notifications) with the picture, and **Printing** shows a card with it. Choose **Pause print** to pause it, or **Looks fine** to let it go on. Each problem of a print is raised once. Where the browser shows actions, such as Chrome and the Mac app, the notification has **Pause** too; on iPhone, tap it to open the card.

The watcher only alerts. It has no way to pause, stop or change a print: only your tap pauses, and only the print it saw. It is on unless you turn off **Settings → Printer → Watch prints for failures**, and it looks only while an AI other than Claude Code is connected under **Settings → Agents**. It asks the Conversation default, or another connected model when that is Claude Code or takes no pictures. Each look is one small request with a picture on your AI plan, about 12 an hour, so about 45 for a 3-hour print. An AI can miss a failure or see one that isn't there, so it doesn't replace looking at the printer.

## Ask the agent to look in on a print

The watcher looks for three failures on its own schedule. For anything else, ask in a chat: "tell me if the brim lifts", "look at it when it reaches the lettering", "remind me at 18:30 to take it off the plate". The agent sets itself a time to come back to that chat, and the chat shows when, and what for. When the time comes it reads what the printer reports, looks through the camera of a P1 or A1 if it needs to, and decides for itself what to tell you and whether to look again. When you should hear of it while you are away, it sends a [notification](devices.md#notifications) that opens the chat. Say "stop watching" to end it.

Each time it comes back is a turn of that chat on your AI plan, as if you had asked. A chat has one such time at a time, at least a minute and at most a week ahead, and it survives a restart of the studio. The agent tells you what it saw and leaves the print to you. It pauses a print by itself only when you asked for that in the chat, such as "pause it if a corner lifts", and it never resumes, stops or starts one because of what it saw.

## Moving from Bambuddy

brozzle no longer prints through [Bambuddy](https://github.com/maziggy/bambuddy). A studio that was set up for it starts as before, keeps its designs, chats and print history, and says in **Settings → Printer** and on **Printing** that the printer has to be connected directly. [Connect the printer](#connect-a-printer) with its IP address and access code.

Prints still waiting in Bambuddy's queue stay there: brozzle no longer follows or starts them, and their cards say so. Bambuddy's keys stay in `bambuddy.json` where the studio keeps its data, unread. Delete that file to take the message away. `npm run connect -- bambuddy`, `brozzle printer bambuddy` and the settings `BAMBUDDY_URL`, `BAMBUDDY_KEY` and `BAMBUDDY_APPROVER_KEY` are gone.
