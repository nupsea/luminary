# Luminary

 **Read. Ask. Write. Master what matters.**
> A local-first study workspace built on your own documents, that measures what you actually know.

[![Release](https://img.shields.io/github/v/release/nupsea/luminary?label=release)](https://github.com/nupsea/luminary/releases/latest)
[![License](https://img.shields.io/badge/license-Apache%202.0%20source%20%7C%20AGPL--3.0%20builds-blue)](#license)
[![macOS](https://img.shields.io/badge/macOS-Apple%20Silicon-black?logo=apple)](#install)
[![Windows](https://img.shields.io/badge/Windows-x64-0078D6?logo=windows)](#install)
[![Linux](https://img.shields.io/badge/Linux-x86__64-FCC624?logo=linux&logoColor=black)](#install)
[![Runs offline](https://img.shields.io/badge/runs-offline-success)](#it-works-with-the-wifi-off)

Point it at a book, paper, video or article. Ask questions and get answers that cite the passage,
write down what you understand, turn what matters into flashcards, and let it schedule the review.
Nothing leaves your machine unless you give it an API key.

<p align="center">
  <img src="assets/images/demo.webp" alt="The library, a document opened in the reader, a question answered beside it with citations that highlight their passages, a note with a diagram, and a teach-back practice session" width="900">
</p>

<p align="center">
  <a href="https://youtu.be/IpvZsIH9g6A"><b>3-minute workflow tour</b></a>
</p>

---

## Install

Download the installer for your system and open it. Every file is also on the
**[latest release](https://github.com/nupsea/luminary/releases/latest)**.

| System | Download | Then |
|---|---|---|
| **macOS** (Apple Silicon, macOS 14+) | [![Download .dmg](https://img.shields.io/badge/Download%20.dmg-000000?style=for-the-badge&logo=apple&logoColor=white)](https://github.com/nupsea/luminary/releases/download/v0.22.3/Luminary_0.22.3_aarch64.dmg) | Open it and drag Luminary to Applications |
| **Windows 10 or 11** | [![Download .exe](https://img.shields.io/badge/Download%20.exe-0078D6?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/nupsea/luminary/releases/download/v0.22.3/Luminary_0.22.3_x64-setup.exe) | Run it; installs for your user only, no administrator prompt |
| **Linux** (Debian, Ubuntu) | [![Download .deb](https://img.shields.io/badge/Download%20.deb-E95420?style=for-the-badge&logo=ubuntu&logoColor=white)](https://github.com/nupsea/luminary/releases/download/v0.22.3/Luminary_0.22.3_amd64.deb) | Open it in your software installer, or `sudo apt install ./Luminary_*_amd64.deb` |
| **Linux** (any x86_64) | [![Download AppImage](https://img.shields.io/badge/Download%20AppImage-FCC624?style=for-the-badge&logo=linux&logoColor=black)](https://github.com/nupsea/luminary/releases/download/v0.22.3/Luminary_0.22.3_amd64.AppImage) | `chmod +x` it and run it |

The Windows installer is not yet code-signed: at *Windows protected your PC*, choose
**More info → Run anyway**.

Everything ships inside the app — Python, the local model server and every dependency — and
first launch fetches the models.

| | Download | Installed | First launch fetches |
|---|---|---|---|
| macOS | 0.6 GB | 1.4 GB | ~1.5 GB of models, then the ~3.4 GB chat model |
| Windows | 0.3 GB | 1.6 GB | the same |
| Linux | 0.6–0.7 GB | 2.1 GB | the same |

### Or install with one command

On Windows and Linux, one command picks the right installer, checks your machine before
downloading anything, verifies the download against its checksum and opens the app. On Debian
and Ubuntu it installs the `.deb` through apt (sudo once), elsewhere the AppImage in your home
folder.

**Windows** — in PowerShell:

```powershell
irm https://raw.githubusercontent.com/nupsea/luminary/master/scripts/get-luminary.ps1 | iex
```

**Linux** — in a terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/nupsea/luminary/master/scripts/get-luminary.sh | bash
```

For a background service, source installs or Docker, see **[docs/install.md](docs/install.md)**.

### What your machine needs

Luminary answers with a model on your machine, so it checks the machine can run one:

| | |
|---|---|
| **Runs local models** | Apple Silicon Mac · Windows or Linux with an NVIDIA or AMD graphics card that the model actually loads onto · at least 16 GB of memory |
| **Does not** | Intel Mac · no graphics card, or only integrated graphics · under 16 GB · a card whose driver is present but which the model does not use (measured on the first answer) |

On a machine that cannot, the app says so at setup instead of offering local models, and the
one-command install says so before downloading and offers to install anyway.
Reading, search, notes, highlights and reviews all work there, and adding an API key in
Settings makes answers and flashcards work too. Summaries and tags written during ingest stay
off unless you choose Cloud mode, which sends document sections to your provider.

### Updating and uninstalling

Run the same command again, or install the new release's `.dmg`, `.exe` or `.deb`; an older
version is never installed over a newer one. Updates never touch your library.

To uninstall, use **Settings → Apps** on Windows, `sudo apt remove luminary` for the `.deb`, or
drag the app to the Trash on macOS. Or run the one-command install with `LUMINARY_UNINSTALL=1`
set (`$env:LUMINARY_UNINSTALL = "1"` in PowerShell): it lists what it will remove and asks first.
Your library — documents, notes, flashcards, settings and models — is kept and its location
printed.

A source checkout is removed with `make uninstall`, which lists what it will remove and keeps the
checkout's library; see [docs/install.md](docs/install.md#what-a-source-install-changes).

---

## Why this and not a chatbot

**Every answer shows its receipts.** A citation names the section and page, and the quote is the
passage itself rather than the model's retyping of it — a model asked to retype a quote will
invent one.

**A flashcard is checked against your document.** A card's quote is verified against the text,
and a card that could not be checked says so. You know which cards are grounded and which are the
model's word.

**It measures what you remember.** Before you flip a card you say whether you know it, so you find
where you are confidently wrong. FSRS schedules the next review.

## Your first five minutes

1. **Add something.** Library → Add Content: a PDF, EPUB, docx or audio file, or a web article or
   YouTube link.
2. **Wait for the card to show Ready.** Usually under a minute.
3. **Ask it something** in the panel beside the document. Clicking a citation marks the passage it
   came from. `⌘K` / `Ctrl+K` searches everything.
4. **Make some cards.** Study → generate from the document → Start Review. Predict before you
   flip.

## Luminary on your phone

The phone app reads your library and writes notes, offline too, and syncs with the computer
running Luminary. It reaches that computer only over [Tailscale](https://tailscale.com), a
private network between your own devices, so the library never goes on the internet. The phone
runs no model: Ask, cards and ingestion stay on the computer.

### What you need

| | iPhone | Android |
|---|---|---|
| The phone app | TestFlight, by invite: not in the App Store yet | The APK from CI: not on Google Play yet |
| Tailscale | [App Store](https://apps.apple.com/app/tailscale/id1470499037) | [Google Play](https://play.google.com/store/apps/details?id=com.tailscale.ipn) |
| The computer | Luminary 0.22.2 or later, and [Tailscale](https://tailscale.com/download), both signed in to the same Tailscale account as the phone | same |

### 1. Tailscale, once

1. Install Tailscale on the computer and sign in. On a Mac, use the app from
   [tailscale.com/download](https://tailscale.com/download).
2. In the [Tailscale admin console, DNS](https://login.tailscale.com/admin/dns), turn on
   **MagicDNS** and **HTTPS Certificates**. Without certificates the phone cannot pair.
3. Install Tailscale on the phone, sign in to the same account and connect.
   - **Android** stops Tailscale in the background unless told not to: Settings > Apps >
     Tailscale > Battery > **Unrestricted**, and Settings > Network > VPN > Tailscale >
     **Always-on VPN**.

### 2. The phone app

- **iPhone.** Accept the TestFlight invite email on the phone, install
  [TestFlight](https://apps.apple.com/app/testflight/id899247664), and install Luminary from it.
  TestFlight offers each new build.
- **Android.** On GitHub, open Actions > CI > the newest green run on `master` > Artifacts >
  `luminary-android-debug` (a GitHub sign-in is needed), unzip it on the phone and open the APK,
  allowing installs from that app once. From a checkout, `make phone-apk PHONE=<the phone's
  Tailscale name>` sends it by Taildrop instead. Each CI build has its own signing key, so
  uninstall the old app before installing a newer one; uninstalling deletes notes not yet sent.

### 3. Turn it on, on the computer

1. Luminary > Settings > Devices > **Reach from your phone**. It names this computer as Tailscale
   knows it: **Turn on**. If it does not, type the name from the admin console's Machines page,
   like `mac.tail1234.ts.net`.
2. Run the `tailscale serve --bg <port>` command it shows, once, in a terminal. The port stays
   the same across restarts. If a Mac says `tailscale: command not found`, run
   `/Applications/Tailscale.app/Contents/MacOS/Tailscale serve --bg <port>`. The first serve on a
   tailnet may print a link to allow Serve: open it, allow, and run the command again.
3. **Check again**. It should say "Tailscale is ready".

### 4. Pair

1. On the computer: **Pair a device**. A QR code shows, with the server address and a code that
   works once, for 5 minutes.
2. On the phone: open Luminary, name the phone, **Scan the code** and point it at the QR code.
   **Cancel** (or Android's back) returns without pairing. Instead of scanning you can type the
   server address and code shown beside the QR code.
3. The library syncs down. The computer lists the phone under Settings > Devices.

### Switching to another computer or library

The phone pairs with one Luminary at a time.

1. On the phone, open **Notes**. If it reads "Notes (N not sent)", reconnect until they are sent:
   unsent notes go only to the server they were written for.
2. Documents > the foot of the list > **Forget this server** > **Forget**. The phone drops its
   token and the documents it saved.
3. Pair with the other computer (step 4). On the old one, **Revoke…** the phone under
   Settings > Devices.

### If it does not work

| You see | Do |
|---|---|
| No QR code after Pair a device | Reach from your phone is off: step 3, then **Show a new code** |
| "Tailscale isn't running on this computer" | Start Tailscale on the computer and sign in, then **Check again** |
| The phone cannot reach the server | On the phone, connect Tailscale, then open `https://<server address>/api/health` in its browser. A JSON reply asking for a token means the network is fine; no answer means `tailscale serve` is not running (`tailscale serve status`) or the phone's Tailscale is off |
| Android keeps going offline | Battery Unrestricted and Always-on VPN (step 1); turn Private DNS off if it is on |
| "This phone's pairing was revoked" | Forget this server, then pair again |

Contributors testing phone builds against a checkout: [docs/phone-testing.md](docs/phone-testing.md).

## It works with the wifi off

In the default Private mode everything — reading, asking, generating cards, reviewing, taking
notes, ingesting files — runs with no connection and no account, and nothing is sent anywhere.
Turn the wifi off mid-session and it keeps working.

## Faster answers, if you want them

A local model is private and slower. With an API key from
[Anthropic](https://console.anthropic.com/settings/keys),
[OpenAI](https://platform.openai.com/api-keys) or
[Google AI Studio](https://aistudio.google.com/app/apikey), answers come from a hosted model:
**Settings → LLM Mode → Answer with your API key**. Only the question and the passages retrieved
for it leave the machine — never the document, the library or your learner record.

| Measured on an M3 Pro, one document, five runs | Local (`qwen3.5:4b`) | Hosted |
|---|---|---|
| First word | ~3.1s | ~2.3s |
| Finished answer | 14–37s | 6–11s |

Search runs on your machine either way, so the key buys the finish, not the start. The installed
apps keep the key in your OS keychain. Docker and headless Linux have no keychain, so there a key
saved in Settings is written to the library database in plain text; the key panel says which
applies before you paste. **Settings → Which model does what** lists every task, the model that
serves it, and whether it runs on this machine.

## What else is in it

| | |
|---|---|
| **Library** | Covers and thumbnails, faceted metadata, collections, tags, reading progress |
| **Read** | PDF, EPUB and web reader with sections, in-document search, highlights, saved position |
| **Ingest** | PDF, EPUB, docx, Markdown, txt, audio, video, web articles, YouTube, Kindle highlights |
| **Ask** | Hybrid retrieval (vector + keyword + graph), Socratic mode, teach-back |
| **Study** | Regular, cloze and code-trace cards; FSRS; prediction calibration |
| **Notes** | Markdown with live preview, wiki-links, backlinks, Mermaid and Excalidraw, annotated snapshots |
| **Dictate** | Speak into a note, answer or question, transcribed on your machine |
| **Figures** | Diagrams and charts from PDFs, described by a vision model so answers can use them |
| **Export** | Markdown vault (Obsidian-compatible), Anki `.apkg`, CSV |

## Your data and logs

| | Library | Log |
|---|---|---|
| macOS | `~/Library/Application Support/sh.luminary.app` | `~/Library/Logs/Luminary/luminary.log` |
| Windows | `%LOCALAPPDATA%\sh.luminary.app` | `%LOCALAPPDATA%\Luminary\Logs\luminary.log` |
| Linux | `~/.local/share/sh.luminary.app` | `~/.local/state/luminary/luminary.log` |

The library is one folder: copy it to move machines. Upgrades migrate it in place. If the app will
not start, its startup screen says why and can open a pre-filled bug report; nothing is sent until
you submit it.

---

## Contributing

Contributions are welcome, AI-assisted ones included — see **[CONTRIBUTING.md](CONTRIBUTING.md)**.
Start from an issue labelled `accepted`, keep the PR to that issue, and sign off your commits.
Running Luminary on your own hardware and filing a hardware report helps without any code.

| Read | For |
|---|---|
| [DEEP_DIVE.md](DEEP_DIVE.md) | Architecture and design decisions |
| [docs/roadmap.md](docs/roadmap.md) | What is built, what is open, what was abandoned |
| [docs/architecture.md](docs/architecture.md), [docs/invariants.md](docs/invariants.md) | The rules a change must satisfy |
| [docs/install.md](docs/install.md) | Source and Docker installs, memory, models, configuration |
| [evals/README.md](evals/README.md) | The retrieval and answer evaluation harness |

Found a bug or have an idea? **[Open an issue](https://github.com/nupsea/luminary/issues/new/choose)**.

## License

Luminary's source code is Apache 2.0 ([LICENSE](LICENSE)), and contributions are accepted under it.
The installers also contain PyMuPDF and ebooklib, which are AGPL-3.0, so a distributed build is
licensed under AGPL-3.0, including for anyone using a Luminary server over a network. Every
bundled package's licence ships in the app as `licenses/THIRD-PARTY-LICENSES.txt`, and the About
dialog links to the source of the running version.
