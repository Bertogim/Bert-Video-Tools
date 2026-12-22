# Bert Video Tools

A desktop suite for working with videos: compress them to take up less space
without losing quality, watch them instantly, and manage everything from a
single window (which also lives in your system tray, like any real app).

Nothing weird to install, no command line, nothing to configure: download,
open, done.

---

## Download

Go to the [Releases](https://github.com/Bertogim/Bert-Video-Tools/releases)
page and grab the file from the latest version:

| Your system | File | What to do with it |
|---|---|---|
| **Windows** | `BertVideoTools-windows-x64.zip` | Extract it wherever you like (Desktop, Documents...) and double-click `BertVideoTools.exe` |
| **Linux** | `BertVideoTools-linux-x64.tar.gz` | Extract it and run `BertVideoTools` (double-click or `./BertVideoTools` in a terminal) |

Each binary carries everything inside (it works even with nothing installed on
the computer). On each release page you can check the **SHA-256** checksums to
verify that the file you downloaded is the original one.

> **Windows may show a blue warning ("Windows protected your PC")** the first
> time you open it: that's because the program isn't signed by a company, not
> because it's dangerous. Click *More info* → *Run anyway*.

---

## First launch

The first time you use something that needs external tools (ffmpeg, yt-dlp...),
the app will show a **"Downloading dependencies"** screen and fetch them by
itself. It only happens once; after that it starts right away.

Everything the app stores lives in your user folder, not in the program folder:

- **Windows:** `%APPDATA%\bertogim-video-tools\Video`
- **Linux:** `~/.local/share/bertogim-video-tools/Video`

That's where the downloaded tools, settings and queues live. If you delete the
program folder or move it somewhere else, you lose nothing.

---

## How to open a video

There are four ways, all valid:

1. **Ctrl+V** — copy a video (or its path) anywhere and paste it into the app.
   Yes, it's that simple.
2. **Drag and drop** — drag the video onto the window.
3. **File picker button** — the classic "choose file" button.
4. **"Open with"** — right-click a video in Explorer/nautilus → Open with →
   Bert Video Tools. (On Linux, after running `install.sh` the app shows up in
   the applications menu and in the "Open with" dialog permanently.)

If the app is already open, a second copy doesn't start: the running one picks
up the video.

---

## Features

### 🗜️ Video compressor (available)

The heart of the app. You tell it **how much you want the file to weigh** and
it works out the best way to get there.

- **Target size (MB):** type "50" and the video will come out at ~50 MB. The
  app shows the computed configuration in real time: codec, video bitrate,
  audio bitrate, channels, resolution and number of segments.
- **Trim:** if you only care about a piece, type the range `HH:MM:SS-HH:MM:SS`
  (for example `00:05:00-00:07:30`). Empty = whole video.
- **Processing speed:** from "Max quality (slow)" to "Very fast". Lower speed =
  better quality at the same size. For everyday use, "Balanced".
- **Preview (10 s):** before spending half an hour, compress 10 seconds to see
  how the quality will look. `previewAll` does the same with the whole video.
- **Advanced options** (collapsible, for those who like to fine-tune):
  - *Audio quality:* automatic, normal (mono), medium or high (stereo).
  - *Resolution:* automatic or forced (4K 2160p, 1080p...).
  - *Format:* the modern one compresses quite a bit better (honest warning
    included: it may not play on old devices).
  - *Double pass:* two analysis passes → better quality on complex scenes.
    Takes twice as long.

#### The queue

You don't have to wait for one video to finish before sending the next: hit
**compress** and the job goes into the **queue**, where you can:

- **Pause** a job and **resume** it later.
- **Cancel** whatever you're no longer interested in.
- Watch each job's progress live.
- **Move the processed videos** to a folder when they finish.

Close the window without worry: the queue stays where it is and the app keeps
running in the tray.

### 📺 Player

Watch the video **while it is being processed or downloaded**, without waiting
for it to finish: streaming goes in chunks and starts almost instantly (with a
small initial burst so you don't see the usual "loading..."). If the connection
drops, it reconnects by itself without restarting the video.

### 🔔 System tray

When the app opens, a **tray icon** appears:

- **Click** the icon → opens the app.
- **Right-click** → menu with *Open* and *Quit*.

Closing the window doesn't close the app (it stays in the tray finishing the
queue); to close it for good, use the tray menu.

### 🌍 Languages

Spanish and English, switchable from the language selector in the header. If
you don't pick anything, it starts in your browser's language.

---

## FAQ

**Do I need ffmpeg or yt-dlp installed?**
No. The app downloads them by itself the first time it needs them.

**Can I keep the program folder on a USB drive and use it on several PCs?**
On Windows yes: extract the ZIP onto the USB drive and run the `.exe`. Data
(queues, downloaded tools) is stored on each PC, not on the USB drive.

**Why does "Downloading dependencies" show up from time to time?**
If a tool is missing or a new version exists, it downloads/updates on its own.
You only wait the first time.

**Where do the compressed videos end up?**
In the same folder as the original (right next to it), and from the queue you
can move them in bulk to another folder.

**The tray icon got stuck as a "ghost".**
That happens if the app was killed hard (power cut, force kill). Reopening the
app cleans up the orphan icons.

**How do I uninstall?**
Delete the program folder and, if you want everything clean, the data folder
mentioned above too. On Linux: `./install.sh --uninstall`.

---

## Problems

If something breaks, please open an
[issue](https://github.com/Bertogim/Bert-Video-Tools/issues) describing what
you did and what happened (and if an error shows on screen, copy it). It will
be looked at.

---

*Curious about how it works inside? There's developer documentation in
[`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md).*
