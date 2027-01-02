# Trying the phone app

How to get the phone app onto an iPhone or an Android phone and pair it with a Mac running this
checkout. Pairing works only over Tailscale (#535): both devices on the same tailnet, the Mac
served at its `https://<name>.ts.net` address.

| Piece | Where it comes from |
|---|---|
| Mac server | `make phone-server`: the production build on :7830, served on the tailnet, Reach from your phone turned on. This checkout's library by default, the one `make dev` and `make luminary` use; `LIBRARY=scratch` serves a throwaway one, `LIBRARY=desktop` the desktop app's |
| Android app | CI keeps a debug APK (`luminary-android-debug`) for each push to master or a PR; `make phone-apk` fetches master's newest, `BRANCH=<branch>` a PR's |
| iPhone app | The manual **iOS TestFlight** workflow builds, signs and uploads to TestFlight |

Before a build reaches a phone, CI launches it: the Android APK on an emulator (the same APK,
built for arm64 and x86_64), the iPhone app on a simulator for every change to the phone's shell
or page. `scripts/mobile/launch_*.sh` read the first screen by OCR and fail unless the pairing
screen shows; `scripts/mobile/icons.sh` fails if the launcher icon is still Tauri's default. The
screenshots and the packaged icon are kept as the `luminary-*-launch` artifacts.

## Once, for every phone

1. [Tailscale admin console, DNS page](https://login.tailscale.com/admin/dns): MagicDNS on, and
   **HTTPS Certificates on**. `make phone-server` refuses to start without them.
2. Tailscale on the phone, signed in to the same account.
3. The first `tailscale serve` on a tailnet may print a link to allow Serve; open it, allow, and
   run `make phone-server` again.

## Once, for the iPhone

The macOS app's Developer ID certificate signs Mac apps only; an iPhone build needs an Apple
Distribution certificate and an App Store Connect profile. `scripts/ios_signing.sh` makes the key
on this Mac (kept in `~/.config/luminary/ios-signing`, never in the repo) and stores the three
secrets `ios-testflight.yml` reads.

1. [Identifiers](https://developer.apple.com/account/resources/identifiers/list) > **+** >
   App IDs > App. Description `Luminary mobile`, Bundle ID **Explicit** `sh.luminary.mobile`.
   No capabilities. Register.
2. `scripts/ios_signing.sh csr`. It prints where the certificate request is.
3. [Certificates](https://developer.apple.com/account/resources/certificates/list) > **+** >
   **Apple Distribution** > choose that request > Download.
4. [Profiles](https://developer.apple.com/account/resources/profiles/list) > **+** >
   Distribution **App Store Connect** > App ID `sh.luminary.mobile` > the certificate from step 3
   > name it `Luminary mobile App Store` > Generate > Download.
5. `scripts/ios_signing.sh secrets <the .cer> <the .mobileprovision>`. It refuses a certificate
   not made from step 2's request, and a profile that is not an App Store one for
   `sh.luminary.mobile` with that certificate.
6. [App Store Connect](https://appstoreconnect.apple.com/apps) > **+** > New App: iOS, a name
   (unique across the App Store; testers see it, and it can change), Bundle ID
   `sh.luminary.mobile`, SKU `luminary-mobile`.

The upload uses the App Store Connect API key the macOS release already has (`APPLE_API_KEY*`).
If the upload step says the key may not upload, give that key the App Manager role, or make a
new one with it and replace the three `APPLE_API_*` secrets.

## Getting a build

**iPhone.** GitHub > Actions > **iOS TestFlight** > Run workflow (master). About 25 minutes, then
5 to 30 more while Apple processes the build. Then App Store Connect > the app > TestFlight >
Internal Testing > **+**, add yourself and the build. Accept the email on the iPhone, install
TestFlight, and install Luminary from it. Internal testing needs no App Review. Each run
uploads a new build number, and TestFlight offers the newest. It runs on GitHub's `xcode-27` runner,
the only one with the iOS 27 SDK that App Store Connect requires from April 2027. When that
Apple-silicon pool queues for hours, pick `macos-15-intel` under Run workflow: it builds with
Xcode 26, good for a `check` and for uploads until then.

**Android.** `make phone-apk PHONE=<the phone's Tailscale machine name>` fetches master's newest APK
(`BRANCH=<branch>` a PR's) and sends it by Taildrop; open it from the Tailscale notification and allow installing from
Tailscale once. Taildrop reaches only a phone whose Tailscale is connected, and Android pauses
it in the background: set Settings > Apps > Tailscale > Battery to Unrestricted. Without `PHONE`
it only downloads (`.luminary/phone-server/apk`). CI signs every debug build with the project's
one debug key (the `ANDROID_DEBUG_KEYSTORE` secret, made once with
`scripts/mobile/android_debug_keystore.sh make`), so a newer build installs over the old one and
the phone keeps what it saved. Removing the app deletes that, so remove it only once: to replace a
build signed before the key existed. A run without the secret (a fork's PR) warns and signs with
its runner's own key; such an APK installs only after the app is removed.

**The computer with your library.** The phone pairs with whichever Luminary you open Settings
in: the pairing code lives only in that process, so the address must lead to it. Settings >
Devices takes the address from `tailscale serve`'s own config, port included, and shows no QR code
when the address leads to another app.

**Two Luminarys on one computer share its ts.net name, one https port each.** The desktop app
keeps `https://<name>` (443); `make luminary TAILSCALE=1` serves this checkout at
`https://<name>:8443`. A plain `tailscale serve --bg <port>` replaces whatever holds 443 and cuts
off the phones paired there, so beside another app use `--https=8443`; Settings > Devices offers
that command when 443 is taken.

| Library | Run | Settings at |
|---|---|---|
| This checkout's, as you use it | `make luminary TAILSCALE=1`: serves it at `https://<name>:8443` (`TAILSCALE_HTTPS_PORT`), turns on Reach from your phone, and stops serving on Ctrl-C. A port that forwards elsewhere is refused (`FORCE=1` replaces it). `make dev` answers the phone under /api too, with `tailscale serve` run by hand | http://localhost:5173 |
| This checkout's, as a production build | `make phone-server` | http://127.0.0.1:7830 |
| An empty one, for trying pairing | `make phone-server LIBRARY=scratch` (kept in `.luminary/phone-test`) | http://127.0.0.1:7830 |
| The desktop app's, served by this checkout | `make phone-server LIBRARY=desktop` | http://127.0.0.1:7830 |

`make phone-server` runs `tailscale serve` and turns on Reach from your phone itself; under
`make dev`, Settings > Devices offers both steps. A real library is refused while `make dev`,
`make start` or the desktop app has it open: stop that first. `make phone-server-stop` stops
the server and its `tailscale serve`.

**One library for the browser and the phone.** `make dev`, `make luminary` (with or without
`TAILSCALE=1`) and `make phone-server` all serve this checkout's `.luminary`, so the phone reads
the library the browser shows. The phone keeps its saved documents when the address changes
(443 to 8443, a renamed machine) and the library is the same. Pointed at another library or
space, it lists only that one's documents and holds the first one's saved copies out of sight;
they read again once it pairs back, and the footer offers to delete them. A Luminary at the
address that does not know the phone's token (another app, or a library replaced) leaves the
phone's copy alone and offers **Pair again**; only a revoke deletes it. The footer names the
space when it is not the default one.

**Keep on this phone** (the footer) saves favorites and the Recently opened row after each sync,
text and images, without their being opened; both are on by default. A kept document is asked
for again only when the change feed names it, or once per app start. Turning a choice off
deletes nothing. The phone syncs while the app is open: on opening, on returning to it, when its
network comes back and every 30 seconds. It does nothing while the app is closed.

**The server address** is that computer's Tailscale name, `https://<machine>.<tailnet>.ts.net`;
Settings > Devices shows it under **Server address** beside the QR code, and scanning fills it
in. It cannot be shorter: Tailscale's certificate covers only the full name. Both parts can be
renamed in the Tailscale admin console (Machines > the computer > Edit machine name; DNS >
Rename tailnet); afterwards Settings > Devices offers the new name.

Settings > Devices reads Tailscale on that computer: it offers its name to turn on with one
click, and says whether HTTPS certificates are on and whether `tailscale serve` forwards to the
app, with the step that fixes each.

## What to test

| # | Do | Expect |
|---|---|---|
| 1 | Phone browser: `https://<name>/api/health` | A valid certificate, then a JSON 401 asking for a paired device's token |
| 2 | Mac: **Pair a device** | A QR code, the code as text and `https://<name>`; the code lasts 5 minutes |
| 3 | Phone app: name it, **Scan the code**, allow the camera | The library's documents, and "Paired with `<name>`" at the foot |
| 4 | Mac: the device list | The phone is listed; "last seen" moves |
| 5 | Force-quit and reopen the phone app | Still paired: the token came back from the keychain or keystore |
| 6 | Phone: **Forget this server** > **Cancel**, then **Forget this server** > **Forget and delete documents** | Cancel changes nothing; Forget returns to pairing, and after pairing again no document is "on this phone" |
| 7 | Mac: **Show a new code**; phone: type address and code, **Pair** | Pairs; lowercase or no dash also works |
| 8 | Mac: **Revoke…** > **Revoke**; reopen the phone app | "This phone's pairing was revoked, and what it saved is gone. Forget it, then pair again."; no document is marked "on this phone" |
| 9 | Pair again; Mac: **Turn off** under Reach from your phone; reopen the phone app | An error with **Retry**: the server no longer answers to the name |
| 10 | Type a code more than 5 minutes old | Pairing fails with a message |
| 11 | Fresh install, **Scan the code**, deny the camera | "Luminary needs the camera to scan the code. You can type it instead." |
| 12 | Phone: open a long document, then go back | It reads section by section; the list now marks it "on this phone" |
| 13 | Airplane mode on; reopen the phone app | "Offline. Documents saved on this phone still read."; the saved document opens; one never opened nor kept cannot be tapped |
| 14 | Airplane mode off; Mac: add a document; phone: switch to another app and back | The new document appears without re-pairing |
| 15 | Mac: write a note on a document; phone: switch to another app and back, then **Notes** | The note is listed under its document's title |
| 16 | Phone: open that note, then **In <document>** | The document opens at the note's section |
| 17 | Phone, reading: the pencil button, type, back arrow | Mac's Notes shows it, attached to the document and the section that was on screen |
| 18 | Airplane mode on; **Notes** > **New note**, type, back; force-quit and reopen | The note is still there, marked "Not sent yet"; the Notes tab counts it |
| 19 | Airplane mode off; **Retry** | "Not sent yet" clears; the Mac has the note once, not twice |
| 20 | Airplane mode on; edit a note on the phone; Mac: edit the same note; airplane mode off, **Retry** | A notice says it changed on your computer too; the Mac keeps its text and gains "Phone copy: <title>" with the phone's |
| 21 | Phone: open a note, the bin button > **Delete** | Gone on the phone and, after a sync, on the Mac |
| 22 | Airplane mode on; write a note; Mac: **Revoke…** the phone; airplane mode off, reopen | The revoked notice says unsent notes stay; the note is still listed. Pair again with the same Mac: it is sent |
| 23 | Phone: open a long book, the contents button, pick a late chapter | It opens there at once; the header (back, contents, note) stays at the top while reading |
| 24 | Scroll up from there for a few screens | Earlier sections appear without the text jumping |
| 25 | Back, then reopen the book; and again with airplane mode on | It reopens where you were reading, both times |
| 26 | Phone open on **Notes**; Mac: edit one note and delete another; wait 30 seconds | The edit shows and the deleted note is gone, without touching the phone |
| 27 | **New note**, tap the title and then the text | The page does not zoom; the formatting bar sits above the keyboard, and stays at the bottom with the keyboard down |
| 28 | Type `- milk`, Enter, `eggs`, Enter, Enter | The second line starts `- `; the third ends the list |
| 29 | Select a word, **Bold**, **Italic**, then **Undo** twice | `**word**`, then `***word***`, with the keyboard up; each Undo takes back one step, never the typing |
| 30 | Make a checklist, back, open the note again, tap an item | It opens rendered with the keyboard down; a tap ticks the item and a second tap unticks it, and **Save** sends it |
| 31 | Reading: the **Aa** button, pick XL and Sepia; open another document | Larger serif text on a sepia page, kept for every document |
| 32 | A web link in a document or note | It opens in the phone's browser; back in Luminary, the page is where it was |
| 33 | Android: type in a note, then the system back gesture; again from a document | The note is saved and the list shows; from a document, back returns to the library. The app closes only from the library |
| 34 | Type in a note, swipe the app away from the app switcher, reopen | The note opens with the text typed, saying it is back where you were writing |
| 35 | With more than 8 notes, type a word from one note's text into **Find a note** | Only notes whose title or text holds it are listed |
| 36 | Unpaired: **Scan the code**, then **Cancel**; again, then Android's back | Each returns to the pairing screen with no error; the camera has stopped |
| 37 | Desktop app: Settings > Devices with Tailscale running | It offers this computer's Tailscale name with **Turn on**, and Pair a device then shows a QR code |
| 38 | Open a note with a heading, **bold** text and a link; tap a word on one line, then **Hide the keyboard**; then tap the link | The tapped line shows its `#` or `**` while the others stay rendered, and the keyboard's suggestions work; hidden, all is rendered again; the link opens in the phone's browser without raising the keyboard |
| 39 | On the desktop, paste an image into a note; on the phone, sync, turn on airplane mode, open the note | The image shows, fitting the screen. Open a PDF with figures that was opened while connected: they show under their sections |
| 40 | Open the Documents tab after a sync | Each document is a tile: a book's or PDF's cover, or a drawn cover with its kind's colour, title and format; the title and kind with its length sit under it |
| 41 | Open two documents, then go back to the library | **Recently opened** lists them, the last one first, and scrolls sideways; the **On this phone** count is 2 |
| 42 | Tap a tile's star; on the computer, open the library | The star fills; the computer lists it as a favorite. Unstar it on the computer: after a sync the phone's star is empty and it leaves **Favorites** |
| 43 | Tap **Favorites**, then Android's back; switch to the list layout, sort by **A to Z**, close and reopen the app | Back returns to all documents; the list layout and the sort are kept |
| 44 | Airplane mode, open the library, tap a star | The covers still show; the star says starring needs a connection and stays as it was |
| 45 | Open **Study** after a sync | One row per collection and book with cards to do, and **Notes** for cards made from notes, each with "N to review · M new"; starred books and Notes first; eight rows, the rest under **N more shelves**; the tab says "Study (N)" |
| 46 | Tap a shelf | A sitting of at most 20 of its cards, the shelf's name at the top; a never-reviewed card is marked **New**; a card rated **Again** comes back once at the end |
| 47 | Finish the sitting | "Keep going (N left)" while the shelf has more; **Back to Study** shows the shelf's counts lowered, and that shelf first |
| 48 | The eye button on a shelf; then **N shelves hidden on this phone** > **Show**; close and reopen the app between | The shelf leaves the list and is listed apart; Show brings it back; both are kept across a reopen |
| 49 | Airplane mode on; study a shelf near the top; tap one far down the list | The first works and the tab says "N reviews not sent to your computer yet"; one far down says, in its own row, that its cards are not on the phone yet |
| 50 | Airplane mode off, wait 30 seconds; on the computer open Study | The not-sent line clears; the computer shows those cards reviewed, counted on today, as one phone session per sitting |
| 51 | Airplane mode on; review a card on the phone; on the computer review the same card; airplane mode off | Both reviews are kept; the card's schedule is replayed in the order they were made |
| 52 | Open two documents; install a newer build over this one (Android: `make phone-apk`, no uninstall; iPhone: the TestFlight update); airplane mode on, reopen | Still paired; both documents read, and the list marks them "on this phone" |
| 53 | Open a document; stop that server and serve the same library at the other address (`make luminary TAILSCALE=1` on 8443, or `make phone-server` on 443); phone: **Forget this server** > **Forget, keep documents**, then pair from the new address | The document is still "on this phone" after the first sync, and opens where you left it |
| 54 | Leave the phone paired; serve a different Luminary at its address (`make phone-server LIBRARY=scratch`); switch to the phone | "The Luminary at this address does not know this phone"; saved documents still open; **Retry** after restoring the first server syncs again |
| 55 | Put the Mac to sleep with Tailscale on; open the phone app | Within about 20 seconds: "Offline. Documents saved on this phone still read." |
| 56 | On the computer, star a document the phone never opened; switch to the phone and wait for "Saving 1 of 1 to keep on this phone..." to go; airplane mode on, open it | It opens with its images; the footer counts it among the documents on this phone |
| 57 | Footer: untick **Favorites**; star another document on the computer; sync | The new favorite is not saved; the one saved before stays |
| 58 | Airplane mode off and on quickly while the library is open | A sync runs as the network returns, without waiting 30 seconds |
| 59 | On the computer, create a space, import one document and pair the phone into it (**Forget, keep documents** first) | Only that space's document is listed; the footer names the space and says the first library's documents stay here |
| 60 | Forget (keep documents) and pair back into the first library | Its saved documents are "on this phone" at once, at the place you left them; the held line is gone |
| 61 | Footer: **Delete them** > **Delete all N** while paired with the second space | The held line goes, and the count of documents on this phone drops |
| 62 | Notes > New note; tap the calendar in the note bar; hide the keyboard; tap the date, pick another day, then set a time | Today's date is written; the calendar opens under it with the keyboard still down; the new day and the time replace it |

Report each row's result, the text of any unexpected error, and the phone model and OS version.
