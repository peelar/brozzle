# Printers

## Connect a printer

1. On the printer's screen, in its network settings, turn on LAN Only Mode and then [Developer Mode](https://wiki.bambulab.com/en/knowledge-sharing/enable-developer-mode). Without both, the printer takes no prints from brozzle. Bambu's cloud and the Bambu Handy app don't reach the printer any more then.
2. Put a memory card or USB stick into the printer if it has none. Prints are sent there, and stay there.
3. Open **Settings → Printer** over HTTPS or on localhost and choose **Connect printer**. Enter the private IPv4 address and eight-character access code shown on the printer, optionally give it a name, and choose **Check and save**. The server checks its certificate and reads its status before saving. This does not start a print.
4. Repeat for more printers, or to update a printer's address or access code. The serial number identifies an existing printer. Give it a fixed address in your router.

On a [server](server.md), `brozzle printer add --host IP --code ACCESS_CODE` does the same on the host, without asking. `brozzle printer list` shows the printers and `brozzle printer remove ID` forgets one. From source, `npm run connect` asks for the same, and in Docker `docker exec -it brozzle npm run connect`.

brozzle needs the ports 8883, 990 and, for the camera of a P1 or A1, 6000 of the printer, and the ones it opens for an upload. It only talks to a device with a certificate from Bambu Lab for that printer's serial number.

With printers connected directly, it can't print in more than one filament at once or print on printers with two nozzles, and only a P1 or A1 sends camera pictures.

### Change colour partway through

Ask for a pause where the colour should change, as a layer, a height, a time ("after about 2 hours", "at 18:30") or a feature of the model. The agent slices the pause into the file the way Bambu Studio's **Add pause** does, with the printer's own pause command, and the approval card says where it pauses and about when. For a print that already runs, it can schedule a pause instead: the Printing page shows it, with a way to cancel it, and it pauses once when the printer starts that layer, so the new colour begins within it. Either way the printer waits until you load the new filament and choose **Resume**, on the printer or the Printing page, and devices with [notifications](devices.md#notifications) on hear of it. brozzle never resumes or starts a print by itself.

Times you say and read in the chat, such as "at 18:30", are on the clock of the device you chat from, which the app sends with each message. Only an agent without one, such as an MCP client, gets the server's time zone. A Docker container is on UTC unless you set `TZ`, such as `TZ=Europe/Berlin`.

### Live camera

For a P1 or A1 connected directly, **Printing** shows what the camera sees while it prints, and the approval card shows the plate before you approve, so you can check that it is clear. The picture changes about once a second while it is on the screen, and brozzle stops asking the camera for it when you scroll away, switch apps or lock the phone. Everyone watching, the print watcher and the photo at a print's end share one picture a second, so more viewers don't load the printer more.

## Print history

In LAN Only Mode, Bambu's cloud no longer keeps your prints, so brozzle does. Every print that ends on a printer connected directly shows in **Printing → Done**, wherever it was started: its name, printer, start, end, how long it took, and whether it finished, was cancelled or failed with the printer's error. A P1 or A1 also gets one camera photo of the plate when the print ends. Open a print to see it larger, mark how it turned out and add a note. For a print of a file brozzle sliced, **Reprint** queues that file again and opens its approval card; nothing prints until you approve it there. With memories on, the agent finds these prints and your notes too, and sees the photo when it troubleshoots one, whatever started it.

brozzle learns of a print from the status the printer reports, and only records prints it saw running: one that starts and ends while brozzle is off isn't kept. The filament used is known only for files brozzle sliced. For this, brozzle only reads the printer's status and camera, and sends it no command.

## Import from MakerWorld

Paste a MakerWorld link into the chat, or choose **New design → Import from MakerWorld** on the Designs page. Brozzle saves the model as a design that names its creator, license and page. When the creator made a print profile for your printer, Brozzle keeps its print settings, such as the layer height, walls and supports, and the agent slices with them. Otherwise only the shape comes. When the model's profiles hold different parts, you choose one. It is printed like any design: sliced here, and started only from the approval card.

MakerWorld lets only a signed-in Bambu Lab account download a model, so sign in once under **Settings → Printer → MakerWorld**. An account made with Google or Apple leaves the password empty and gets a code by email. The server keeps the sign-in, never the password, and uses it for MakerWorld downloads alone, never for Bambu Cloud printing or your printers.

## Why an agent can't start your printer

A chat model that can heat a nozzle by mistake is a bad idea, so the limit isn't in the prompt. The agent has no tool that starts a print. It can slice, queue, and put up a card. Only the code behind the button on that card starts a print: for the one job on the card, only if the file, the printer and the spool are still the ones you saw, and once, even if the server crashes in between. When it isn't clear whether the printer took a job, brozzle asks you to look and doesn't send it again.

The printers' access codes are held by the server. The setup form sends the code to your server once. The server never returns stored codes to the browser, agent or designer. The server itself has them and could start a print, so whoever can change its code or read its data can too. With Bambuddy, a second service enforces the limit.

## The print watcher

While a P1 or A1 connected directly prints, the studio shows its camera to your AI: every minute during the first two layers, where most prints fail, then every 5 minutes. When the AI sees spaghetti, a part that came loose or a blob on the nozzle, you get a [notification](devices.md#notifications) with the picture, and **Printing** shows a card with it. Choose **Pause print** to pause it, or **Looks fine** to let it go on. Each problem of a print is raised once. Where the browser shows actions, such as Chrome and the Mac app, the notification has **Pause** too; on iPhone, tap it to open the card.

The watcher only alerts. It has no way to pause, stop or change a print: only your tap pauses, and only the print it saw. It is on unless you turn off **Settings → Printer → Watch prints for failures**, and it looks only while an AI is connected under **Settings → Agents**. Each look is one small request with a picture on your AI plan, about 12 an hour, so about 45 for a 3-hour print. An AI can miss a failure or see one that isn't there, so it doesn't replace looking at the printer.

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

A user also needs `api_keys:create` while making the key. Take it away afterwards. brozzle refuses an agent key that may start prints: an admin's, or one with `queue:start_unreviewed` or `queue:update_all`.
