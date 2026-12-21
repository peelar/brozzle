<p align="center">
  <img src="docs/logo.svg" width="128" alt="brozzle logo: a printer nozzle drawing the letter B">
</p>

<h1 align="center">brozzle</h1>

<p align="center"><strong>Your bro with a 3D printer.</strong></p>

Tell it what you need. It designs the part, slices it and queues it. Nothing prints until you say so. Brozzle runs on your Mac or a server you host and works with Bambu Lab printers over the local network.

Use the [`brozzle` CLI](docs/server.md#set-it-up-with-an-agent) to check studio setup, pair devices and connect printers from a terminal.

## What it does

- **Designs.** It models in [SolidCraft](https://github.com/tangency-labs/solidcraft) and saves every version with pictures, an STL and the editable source.
- **Slices for the purpose.** Prototype to check the fit, standard for one-offs, production for the finished product.
- **Compares orientations.** Ask whether a part prints better on its side or without supports. Brozzle slices each option for time, filament and likely problems, without saving them, and the approval card says when the part was turned. The saved design stays as it is.
- **Flags risks before you print.** Local slices flag overhangs without supports and warnings from the saved design, such as thin walls or holes that miss their targets. With memories on, a directly connected printer’s approval card also shows if you last marked the same version or slice as failed or needing changes with that printer, material, nozzle and plate.
- **Lets you step in.** Change a design's named dimensions, edit it in SolidCraft, or look through the layers of a slicing. The chat and these tabs show the same job.
- **Asks first.** Every print gets a card with its time, filament and plate. Only the button on that card starts it.
- **Several chats.** Each has its own conversation, and they can work at the same time. Pick a chat's model and effort in its message box, or set the defaults in **Settings → Agents**.
- **References.** Type `@` or choose **+ → Reference** to search this studio’s chats, designs and projects. Remove a selection with × before sending. Your AI provider receives recent chat excerpts, details of the selected design version or a project summary, even when automatic memory recall is off.
- **Tells you.** Turn on notifications for a phone or browser, and the studio sends them itself when a print ends or a printer stops. See [Notifications](docs/devices.md#notifications).
- **Watches the print.** Your AI looks at a P1's or A1's camera while it prints and alerts you, with the picture and a Pause button, when it sees spaghetti, a loose part or a blob. It never pauses by itself. For anything else, ask in a chat: it comes back by itself to look, and tells you what it saw. See [The print watcher](docs/printers.md#the-print-watcher) and [Ask the agent to look in on a print](docs/printers.md#ask-the-agent-to-look-in-on-a-print).
- **Pauses where you say.** For another colour, a magnet or a nut to put in, or a look at the part. The card says where it pauses and what for, and the printer waits until you resume. See [Pause a print partway through](docs/printers.md#pause-a-print-partway-through).
- **Keeps going.** Close the browser or restart the server, and it picks up where it was.
- **Keeps a record.** Designs by version, and a board of planned, running and finished prints. With printers connected directly, Done keeps every print that ends on them, also those started in Bambu Studio, Handy or on the printer, with a camera photo of the plate at the end, your note, and **Reprint** for files Brozzle sliced.
- **Troubleshoots a failed print.** In Done or the original chat, choose **Troubleshoot** or **With photo**. Review the draft before sending it. With memories on, Brozzle can compare the printer report, settings from the saved local slice and earlier attempts to suggest one change to try. Nothing gets reprinted.
- **Remembers what worked.** Tell Brozzle how a part fit, pick the opening that worked on a test strip, or mark a print in Done. Brozzle can look up the original chat, including the latest result on its fit card, and link back to it even after you archive it. Edit or forget print outcomes on the print itself. Turn off **Settings → Memories → Use memories** to pause recall and learning. Your AI provider can see retrieved messages, pictures, fit tests and print results.
- **Imports from MakerWorld.** Paste a link in the chat or on the Designs page. The design keeps its creator and license, and the creator's print profile when one fits your printer. It needs a Bambu Lab sign-in, used only for those downloads.
- **Shares designs.** A link or file holds the shape and its dimensions, and nothing about your studio. Whoever opens it can change them.
