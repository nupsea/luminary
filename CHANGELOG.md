# Changelog

All notable changes to Luminary are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **`/date` puts today's date in a note, and `/now` the date and time**, at the start of a line or after a space; Cmd/Ctrl+Shift+D does too. Click the date to pick another day or set a time. It is plain text, `Sat, 2 Jan 2027`, so search, exports and the phone read it; the phone's note bar has a date button and the same calendar.

### Changed
- **Background work waits while a question is answered.** Image analysis and other model jobs stop when you ask and start again afterwards; a question waits only for an image it asks about, and says so.
- **A note image's toolbar sets its size.** S, M and L replace the pencil that opened the image's Markdown, which read as a second drawing tool beside Annotate; double-clicking an image no longer opens it either.

### Fixed
- **"What is this about?" shows the document summary at once**, with no model call, and says so; "give a brief about <title>" counts too. Asked for a length, a form or an angle, the model still writes the answer from it.
- **"What is my library about?" answers from the library's summary.** It searched for passages that mention libraries.
- **A question about a page with screenshots starts sooner**: 18 seconds to the first word, from 28, on a 14B model. Text read from images was capped by words, and a script runs to three tokens a word; the cap now counts tokens.
- **Quiet background work covers a new import.** Only jobs resumed after a restart rested between model calls; a new document's ran back to back for minutes.
- **A diagram can be set to small, medium or large**, and is drawn at the size its note names. A click on it no longer opens its Markdown.
- **A note is described once you stop editing it**, not after every save.
- **A Substack article imports with its text.** Its comment links made it read as a contents page, and with no linked page to import every block of the article was dropped as repeated furniture, leaving an empty document.
- **Words beside bold, italic or linked text keep their space in an imported article.** Substack and similar pages read "learninghow to think"; re-import an article to repair it.
- **Re-importing shows its progress and then the new text.** The reader kept the old page, blank for an empty article, until it was reloaded; a re-import that cannot start now says why.
- **One dead image host no longer holds up an import.** A page's images are fetched side by side and an unreachable host is given up on: one page went from 77 seconds to 9.
- **A link that cannot be imported says what to do.** A site that refuses automated reading, a missing page and a file with no text each get a plain message; an empty file used to finish as an empty document.
- **A Wikipedia link imports.** A site that refuses the first request is asked once more by name, with the project's public address as the contact its robot policy asks for.
- **A GitHub repository page imports as itself**, not with its issues and pulls as chapters, and a contents page ending in `index.html` brings its pages.
- **Two notes started with the same text stay two notes.** A new note within five seconds of an edited one opened the edited note.

## [0.24.1] - 2027-01-02

The phone keeps what it saved, and saves what you keep. An update, a re-pair at another address or another Luminary answering at the paired one no longer deletes the documents on the phone; only a revoke does. Favorites and recently opened documents are saved without being opened, another space's copies wait for the phone's return, and a sync reads a day of changes in a few requests. There is no database migration.

### Added
- **Keep on this phone: favorites and the Recently opened row**, text and images, saved after a sync without being opened, and asked for again only when the computer changes them. Both are on by default, in the phone's footer.
- **The phone holds another space's saved documents** when paired with a different one, and has them back, at their place, on pairing again; the footer counts them and deletes them on request. The footer names the space it reads, and says how much the phone stores and whether the phone may clear it when short of space.

### Changed
- **A sync reads the documents and notes the feed names a hundred to a request** (`GET /documents?ids=`, `GET /notes?ids=`), where each cost a Tailscale round trip; a book's windows and long sections are read four at a time. A server older than 0.24.1 is read as before.
- **A book re-imported while it was being saved is read again**, caught by the import each window names (`revision`) even when its section count is unchanged.
- **The phone syncs when its network returns**, not only every 30 seconds.
- **The phone app carries the release's version.** It said 0.1.0 in every build; `scripts/version.sh` now sets it with the rest.

### Fixed
- **The phone keeps the documents it saved unless it is revoked.** Any 401, including one from another Luminary at the paired address, deleted everything; re-pairing at a new address, or forgetting a server, did too. The server now says whether a token was revoked or is unknown, and only a revoke deletes (I-93). Forget this server offers to keep the documents. A save still running when the revoke arrives cannot write the text back.
- **An Android test build installs over the last one.** Each CI runner signed with its own debug key, so every update meant removing the app and what it saved; CI now signs with one key kept as a secret.
- **A server that never answers shows the phone as offline within 20 seconds**, instead of holding back every sync and unsent note.
- **Opening a document logs no errors** (#738). A document in no collection, or never opened, answered 404 three times and filled the console; both now answer null, and 404 means the document does not exist.
- **An eval run names the build it measured** (#737), the backend's own commit beside the harness's; one harness against two builds recorded both as the harness's. The `code` set, whose `.py` source the app does not ingest, is no longer listed as runnable.
- **`make phone-server` serves this checkout's library by default**, the one `make dev` and `make luminary` (with or without `TAILSCALE=1`) use, so the phone and the browser read one database. `LIBRARY=scratch` serves the throwaway one.

## [0.24.0] - 2026-12-31

The year's last release decides the models from measurements: a more accurate answer-ranking model, as a choice, and the embedder made a setting so January can decide the multilingual one on the real pipeline. A full review of the app fixed what a learner meets first: search lists passages, notes and cards in turn, a book has one name everywhere, Study's shelves fit a phone and say when cards wait for their chapter, a book's prefaces are sections of their own, and model pickers offer only models that write. The default search is unchanged: twelve eval sets read the same HR@5 and MRR on 0.23.0 and 0.24.0, each on a library it ingested itself.

### Added
- **An accurate answer-ranking model, as a choice.** Settings > Answer ranking offers bge-reranker-v2-m3 beside the default MiniLM-L-12. Through the app's own search it puts the answering passage in the top five more often on nine of twelve eval sets and less often on none, and the other three were already at 1.0 (HR@5 Alice 0.775 to 0.825, French Alice 0.650 to 0.800, The Time Machine 0.650 to 0.750, Frankenstein 0.475 to 0.600, The Odyssey 0.550 to 0.675, Dive into Deep Learning 0.900 to 0.920). Each search waits 2 to 3 s for it instead of about 0.2 s on the Mac it was measured on, and longer on a slower one, so the default stays. It is a 2.2 GB download, used only once it is on disk (#446).

### Changed
- **The embedder is a setting (`EMBEDDER`, default `bge-small`), so a multilingual one can be measured.** Nothing changes for a library unless it is set. A vector table of another width is now refused with a message naming the re-embed, where before the note table would have been dropped (#445).
- **The iPhone build uses Xcode 27 and the iOS 27 SDK**, on GitHub's `xcode-27` runner. From April 2027 App Store Connect refuses an upload built with an older SDK; the app already targets iOS 15. The Intel runner stays as a choice when the Apple-silicon pool is short, with Xcode 26 (#666).
- **`make luminary` and `scripts/dev-logs.sh` start Phoenix beside the backend**, with its log lines marked `[PHOENIX]`. A backend with `PHOENIX_ENABLED=true` and no Phoenix running logs once that spans are dropped and how to start it. Traces stay in `<data dir>/phoenix`; Phoenix 23 upgrades a 13.3 trace store in place on first start. `PHOENIX_GRPC_PORT` is now read by `scripts/phoenix.sh` from the environment, not from the backend's settings.

### Fixed
- **Keyword-only search returns its best match first.** It carried raw BM25 scores, where lower is better, into a sort that puts the highest first, so every `strategy=fts` search came back worst first. No search a reader runs takes that path, but every keyword arm in the eval history was wrong: on one library The Time Machine reads HR@5 0.425 where it read 0.075, and French Alice 0.625 where it read 0.050, so #444's "keyword search scores 0 on French" was this, not stemming. Fused and reranked results are unchanged to four decimals.
- **A book's preface and foreword are sections of their own, with their text.** The Odyssey's two prefaces ran into an untitled first section with its title page, and a section headed "Preface" in a text or Markdown book was dropped with everything in it. A footnote number set against a heading's last word ("THE VISIT TO THE DEAD.88") is no longer part of the heading. Re-import a book to take the new sections.
- **Search (⌘K) no longer lists every flashcard above every passage and note.** Cards carried a fixed score of 0.5 against passages' RRF scores of at most 0.033. The three kinds are now taken in turns, each in its own order (#727).
- **A book is named the same everywhere.** The library card said "The Odyssey" while its cover, the reader, Continue reading, Ask's scope, search, Study and the phone said "the_odyssey".
- **Study's shelves show their names on a phone, and say when cards wait for their chapter.** At phone width the columns left the name no room. A book whose cards all wait for its chapter's practice read "0 due, 0 new" beside "4 flashcards" in the library; it now says "4 cards wait for their chapters".
- **Model pickers no longer offer an embedding model.** nomic-embed-text was listed as a model to answer questions and write cards; a model Ollama does not list as able to complete text is left out.
- **The library says why it could not load.** It said "Check that the backend is running" when the backend was running and had refused the request, with its reason.
- **Note clustering and a collection's cohesion work in the desktop app.** Both read note vectors through pandas, which the app does not install: clustering failed with `No module named 'pandas'`, and a collection's health never showed its cohesion. Development and CI had pandas only because Phoenix pulled it in, and the tests mocked the call. Vectors are now read from LanceDB's own rows, a test runs that read on a real table, and another fails if app code reaches pandas again.
- **Quitting closes the library's database.** Shutdown stopped the background work but never closed the database connections, so each one kept a thread and an open handle on the file until the process ended. The enrichment queue now finishes the check it is in before it stops, and every library's connections are closed. In the test suite the same leak left up to 25 open connections in one worker, the likeliest cause of the Windows CI worker that hung for 120 s in a SQLite call on a new library (#476).

### Security
- **pyarrow 26.0.1**, in the app and in the evals harness. Earlier releases bundle a Brotli decoder with an out-of-bounds write. 26.0.1 is the first fixed release, taken over 27.0 to keep the change small for LanceDB. Every backend test passes on it (#670).
- **minimatch 11.0.31 in the front-end tooling.** typescript-eslint pulled 11.0.13, which can take superlinear time to compile a pattern. Nothing here ships: it only runs in the lint step (#670).
- **Phoenix runs as its own process, on 23.5.0.** The backend's dev environment carried arize-phoenix 13.3 with authlib 1.6 and strawberry-graphql 0.287, 13 Dependabot alerts with two critical, and could not move: a fixed Phoenix needs an openai release LiteLLM refuses. Phoenix now runs from its own locked environment (`tools/phoenix`, started by `scripts/phoenix.sh`), with authlib 1.10 and strawberry-graphql 0.341; the backend keeps only `arize-phoenix-otel` to send it spans. Its gRPC receiver now binds 127.0.0.1 too, where 13.3 bound every interface. Nothing here ships: tracing is a development tool (#670).

## [0.23.0] - 2026-12-30

Study on the phone, and the measurements that decide the models: the phone reviews cards offline, one shelf at a time, with the shelves it does not need hidden; the vision model that reads figures is now chosen on a measurement (qwen3.5:4b stays) and released when VISION_KEEP_ALIVE says; non-English retrieval is measured, so 0.24.0 decides the embedder and the reranker with a French golden beside the English ones. On the phone, the Contents and text size keep your place. A long document's pages load several times faster, and search no longer corrects a new book's words, or an accented word, into other words.

### Added
- **`make eval-figures` measures how well each vision model reads figures**, on 15 figures (11 from Dive into Deep Learning, 4 drawn charts, a table and a code screenshot) and a blank control, through the request the app sends. The default, qwen3.5:4b, read as well as any candidate at the smallest footprint, so it stays; the numbers are in `docs/eval-coverage.md` (#124).
- **The follow-up eval covers a narrative book and the answer's citations.** 30 hand-written rows over The Time Machine join the 60 over d2l and Sutton & Barto, and `make eval` now runs the follow-up search arms (recorded, not gated). The chat arm reports whether the answer cites the passage the follow-up is about, matched by chunk id, and with `JUDGE=<model>` whether each shown citation supports the answer (#440).
- **Retrieval is measured in French.** `book_alice_fr` asks book_alice's 40 questions over the 1869 French translation, so the language is the one variable. On today's stack French scores HR@5 0.650 against English 0.775, and MRR 0.405 against 0.594, so 0.24.0 measures a multilingual embedder on it beside the English goldens. A run now stops and names any source that failed to ingest, where before its rows searched the whole library and scored 0 as if measured (#444, #701).
- **Study on the phone.** A Study tab lists the shelves with cards to do: each collection, each book and the cards made from notes, with its reviews due and new cards. The shelves last studied on the phone come first, then starred books and the Notes shelf; the first eight are listed and the rest wait under "more shelves"; a shelf the reader does not want, such as a test document's, is hidden on the phone and listed apart to bring back. A shelf is studied a sitting of 20 cards at a time, due reviews first, with Keep going after: the question, Show answer, then Again, Hard, Good or Easy. It works offline: the first six shelves keep up to 40 cards each on the phone, and each review is kept with the time it was made and sent when the phone connects; a sitting's reviews are filed as one study session on the computer. A review made offline merges with reviews made on the computer meanwhile: the card's schedule is replayed in the order the reviews were made, and none is lost. Phone reviews count toward streaks and accuracy on the day they were made (#458, #712).

### Fixed
- **The vision model is released a minute after a document's figures, as `VISION_KEEP_ALIVE` says.** The setting was sent with each figure, where the route to Ollama dropped it, so the model stayed for Ollama's default (5 minutes, or `OLLAMA_KEEP_ALIVE`). It is now set through Ollama once a document's figures are read, and only when the vision model is loaded and is not also the chat or background model, which the next question would have to reload (#705).
- **A long document's pages load faster in the reader, on the phone and the computer.** Each page of sections read every chunk of the document to find its own; it now reads only its sections' chunks. Paging through a 13,000-chunk manual fell from 7.8 s to 1.0 s, and the phone re-checking an unchanged book from 6.9 s to 1.0 s. The pages are byte-identical, so a phone's stored copies stay valid.
- **A database connection closed during a cancelled request no longer leaves its close waiting forever.** When a request was cancelled while its connection was being dropped, the two closes it ran in parallel left one waiting on a thread that had already ended. In the app that leaked a task each time; in the Windows test job it held a test's teardown until the worker was killed, the crash behind #476.
- **On the phone, a document's Contents and text-size panels open where you are reading.** They opened at the top of the document, so a reader any way into it saw nothing happen when tapping either button. Both now open in the bar at the top of the screen, and the Contents open at the section being read, marked.
- **On the phone, picking a section from a document's Contents shows that section.** Images loading above it pushed it down the page after the jump, and on a short section the reader could end up back at the start of the book. A section reached from the Contents, a saved place or a note now stays in view until you move the page yourself.
- **On the phone, a new text size keeps your place in a document** rather than leaving you wherever the reflowed text puts the page.
- **A question asked right after an import keeps its words.** Search corrects a query word the library does not contain to the nearest one it does, and it read the library's words from a copy kept ten minutes. For ten minutes after an import, a question about the new book had that book's own words corrected into other books' ("before dawn" became "before down", "pork-butcher" became "work-butcher"). The words are now read again whenever the library's passages change (#444).
- **An accented word is no longer corrected in pieces.** The same correction read only unaccented letters, so "incontrôlable" was cut into "incontr" and "lable", and "lable" became "table". It now reads whole words in any script, and leaves alone a word in a script other than Latin (#444).
- **A technical document no longer suggests "Explain the tradeoff between A and B".** The template paired the document's two most frequent entities and asserted a tradeoff the text rarely draws, such as "between ready and good". Ask answered it "not in the text" 8 of 18 times in #66's first run, 50 documents on the code before and after #694; the other template questions, 0 of 82. The remaining templates move up, so a document still gets four (#66).
- **A code screenshot keeps its description.** A vision model transcribing code wrote the docstring as a Python string, which is not JSON, and the description was dropped; three of four models did this on the eval's code screenshot. The figure request now asks the model for JSON, which keeps the reply readable (#124).

### Security
- **The evals harness takes the fixed releases flagged by Dependabot** (#670): datasets 5.0.1 and fsspec 2026.6.0, filelock 4.7.0, litellm 1.115.1, the langchain and langgraph packages, multidict 6.9.1, python-dotenv 1.2.5 and Pygments 2.21.1. langsmith and langgraph-sdk now use meteorjson, Trail of Bits' fork of orjson, so the harness no longer installs orjson 3.11.7. Nothing here ships: the evals run in their own environment.
- **lxml-html-clean 0.4.9 and lxml 6.2.1.** Earlier notes held lxml-html-clean back for justext; 0.4.9 installs beside justext 3 and every HTML import test passes on it (#670).
- **postcss-selector-parser 6.1.6 in the front-end build.** @tailwindcss/typography pinned 6.0.10, which parses a selector in quadratic time; the build now uses Tailwind's own copy, and the stylesheets it writes are byte for byte the same (#670).

### Known issues
- **Resolving "he" to "the Time Traveller" halves follow-up retrieval on The Time Machine** (HR@5 0.40 as typed, 0.20 rewritten, rerank on). He narrates his own story, so his name sits almost only in the frame chapters and the reranker ranks those first. A query rewriter (#441) has to be measured against this (#440).

## [0.22.8] - 2026-12-28

Practice cards and suggested questions held to what the text says: the Practice panel writes its cards from the ideas a passage teaches, as chapter cards do, a card that only says its question back is refused, and a suggested question is offered only when Ask can answer it.

### Changed
- **The Practice panel writes its cards the way chapter cards are written.** The model first notes the ideas a student should learn from the passage, then writes one card per idea from the sentences that carry it, through the chapter cards' gates; it stops once it has the cards asked for. Chapter cards passed the owner-rated gate where the Practice panel's cards did not (#330). A reader's selection still gets one card per sentence. `FLASHCARD_WRITER` (`notes`, `units` or `prompt`) replaces `FLASHCARD_UNIT_SELECTION`, which is now ignored.

### Fixed
- **A card whose answer only says its question back is refused**, such as "It was a deduction of the greatest importance" for a question about that deduction's importance (#330).
- **A document no longer gets template questions when the model leaves the quotes off its questions.** Writing `"question": Why does Iceberg belong early?"`, every question in the reply at once, made the whole reply unreadable, and the document showed unchecked questions such as "What role does data team play in this domain?" instead. It happened for 4 of the 22 documents asked so far in #66's runs. Such a reply is now repaired before it is read (#66).
- **A suggested question is offered only when Ask can answer it.** Each question a document's chips would show is first retrieved as Ask retrieves it; one whose quoted passage retrieval does not reach, or whose best passage the reranker scores irrelevant, is dropped. On the Odyssey this drops the question that started #66 ("How do Minerva's arguments lead to the Phaeacian ship journey"); a question whose premise is false but whose subject the text discusses ("Who is Calypso's husband?") still passes, as in #158 (#66).

### Known issues
- **The Practice panel's cards are not yet rated against the gate (#330).** Two fresh runs (33 cards) are written and checked against their sources, with 3 answers wrong; the owner's framing rating decides whether they pass (at least 6 in 10 kept and correct, at most 1 in 10 discarded).
- **A Practice request takes longer:** about 2 to 2.5 minutes for 5 cards on qwen2.5:14b, where the unit path made one call per batch. A passage whose cards the deck already has can fall back to one that includes front matter the import did not mark, such as a copyright page.
- **A false premise about a subject the text discusses can still be suggested** ("Who is Calypso's husband?"): the reranker scores it as relevant as a true question (#66, #158). #66's two 200-question runs are not yet taken.
- **The real-device pass (#657) is not complete**, as in 0.22.7.
- **General knowledge is still allowed only on factual questions** (#443), as in 0.22.7.
- **Web articles imported before 0.18.0 can keep a broken image**; Re-import repairs them.
- **The iPhone app is built with the iOS 26 SDK** (#666), as in 0.22.7.
- **No feature's retention effect is reported yet,** as in 0.22.0.
- **Advisories with no fix to take**, as in 0.22.5.
- **The Windows CI worker exit** (#211, #476) still fails a run now and then; a re-run passes. The Windows job now records who ends a worker (#693), and no worker died in 8 runs with it on.

## [0.22.7] - 2026-12-28

Answers that cite what explains, and books that render: a book's index stays out of Ask, general knowledge sits apart from the sources, converted math typesets, and the phone's library has covers and favorites.

### Added
- **The phone's library shows covers, with Recently opened and Favorites rows.** Documents are tiles with the computer's cover, or one drawn from the kind and title, saved on the phone so they show offline; a list layout, shelves for Favorites and On this phone, and a sort by newest, last opened or title are a tap away. Android's back returns from a shelf or a search to the whole library.
- **A document can be starred from the phone.** A favorite is the computer's: the phone shows the same stars, and one set on either shows on the other. A paired phone may set it under its note-writing permission; a computer on an older Luminary says to update it.

### Fixed
- **A book's index is no longer retrieved or cited in an answer.** An index matches every term in the book and explains none, so Ask cited index pages beside the passages that answer. A section that reads as an index, most of its lines a term and the pages it is on, is now left out of retrieval; it stays in the reader and in-book search. Books already in the library are checked on upgrade (#442).
- **Math in converted books is typeset.** Formulas whose opening `$$` the import lost now render, and shell text whose dollars paired up as math shows as text instead of red TeX (#687).
- **A web image that could not be saved keeps its full address**, so it can still load from the site instead of asking the reader's own server for `/static/...` (#687).
- **General knowledge in an answer is set apart and cites nothing.** An answer's "not covered in your documents" part now shows in its own block under the sources, with no passage chip; an answer wholly from outside the documents shows no sources, says the documents do not answer it, and never shows more than low confidence, and one partly outside never shows high. A question Luminary suggested loses any such part, and one answered only from outside the documents shows as not found (#443, #66).

### Known issues
- **The real-device pass (#657) is not complete.** Android was tested on a phone with 0.22.6 (notes, note images, documents); the phone library's tiles and favorites (#686) and the iPhone build are not yet tested on a phone, and a phone keyboard's suggestions and autocorrect in the live editor are not yet seen. Checkpoint D's measurements are not taken.
- **General knowledge is still allowed only on factual questions.** #443's rule allows it, labelled, on every intent; that prompt change waits for the refusal and chat-routing evals.
- **Web articles imported before 0.18.0 can keep a broken image** (a `/static/...` path, or an InfoQ URL cut at a parenthesis); Re-import repairs them.
- **The iPhone app is built with the iOS 26 SDK.** App Store Connect asks for iOS 27's, which needs Xcode 27; no GitHub runner image has it yet (#666).
- **No feature's retention effect is reported yet,** as in 0.22.0.
- **Advisories with no fix to take**, as in 0.22.5: orjson, lxml-html-clean (held by justext), KaTeX, and Rust crates under Tauri; chrono (RUSTSEC-2026-0543) has no fixed release.
- **The Windows CI worker exit** (#211, #476) still fails a run now and then; a re-run passes.

## [0.22.6] - 2026-12-27

A note's images and a document's figures on the phone, offline too.

### Fixed
- **A note's images show on the phone, and offline.** The phone saved a note's text but none of its images, and an image drawn from the server is refused without the phone's token; each sync now saves the images the notes name, as a document's are saved, and the editor draws the phone's copy (#684).
- **A document's figures show on the phone.** The desktop reader draws a PDF's or book's extracted figures under their sections; the phone drew none. It now saves them with the text and places them as the desktop does (#684).
- **The desktop reader shows every figure, not the first 20, and none twice.** It asked for one page of a document's figures: DDIA showed 20 of its 104. An article's or EPUB's figures are mostly its own inline images, and each was drawn again under its section (#684).
- **A long note's images and blocks render as soon as it opens.** The live preview drew only what the parser had reached when the note opened, about the first 3 KB, and left the rest as markdown until the next tap or edit (#684).
- **On the phone, a large image or a long code line no longer widens the note past the screen**; the image fits the width, and the code block scrolls on its own (#684).

### Known issues
- **The real-device pass (#657) is not complete.** The live note editor (#679), the note bar and checklist (#672), the scanner's Cancel (#674) and note images and document figures (#684) are not yet tested on a phone: the editor is tested in Chrome with touch, and the apps start on the iOS simulator and an Android emulator in CI, but a phone keyboard's suggestions and autocorrect in the editor are not yet seen. Android was last tested before #662; Checkpoint D's measurements are not taken.
- **The phone shows no collections;** its library is shelved by favorites and what is on the phone, searchable past 8 documents.
- **The iPhone app is built with the iOS 26 SDK.** App Store Connect asks for iOS 27's, which needs Xcode 27; no GitHub runner image has it yet (#666).
- **No feature's retention effect is reported yet,** as in 0.22.0.
- **Advisories with no fix to take**, as in 0.22.5: orjson, lxml-html-clean (held by justext), KaTeX, and Rust crates under Tauri; chrono (RUSTSEC-2026-0543) has no fixed release.
- **The Windows CI worker exit** (#211, #476) still fails a run now and then; a re-run passes.

## [0.22.5] - 2026-12-27

Checklists in a note, and steadier release builds.

### Fixed
- **A numbered checklist item draws a box,** on the phone and the desktop. The checklist shortcut turned `1. item` into `1. [ ] item`, whose brackets then showed as text, and the shortcut again made `1. [ ] [ ] item`; the box now sits after the number, and the shortcut ticks it (#682).
- **A checklist item written with two spaces, `-  [ ] item`, no longer shows a stray bracket** beside its box (#682).
- **The installer builds retry a download GitHub refuses for a moment.** 0.22.4's Linux build failed twice on a 503 for Ollama's licence file (#681).

### Known issues
- **The real-device pass (#657) is not complete.** The live note editor (#679), the note bar and checklist (#672) and the scanner's Cancel (#674) are not yet tested on a phone: the editor is tested in Chrome with touch, and the apps start on the iOS simulator and an Android emulator in CI, but a phone keyboard's suggestions and autocorrect in the editor are not yet seen. Android was last tested before #662; Checkpoint D's measurements are not taken.
- **The phone shows no collections;** its library is shelved by favorites and what is on the phone, searchable past 8 documents.
- **The iPhone app is built with the iOS 26 SDK.** App Store Connect asks for iOS 27's, which needs Xcode 27; no GitHub runner image has it yet (#666).
- **No feature's retention effect is reported yet,** as in 0.22.0.
- **Advisories with no fix to take**, as in 0.22.4: orjson, lxml-html-clean (held by justext), KaTeX, and Rust crates under Tauri; chrono (RUSTSEC-2026-0543) has no fixed release.
- **The Windows CI worker exit** (#211, #476) still fails a run now and then; a re-run passes.

## [0.22.4] - 2026-12-26

The phone's notes render as they are written, and pairing a phone with a development web app.

### Changed
- **A note on the phone renders as it is written.** There is no Read or Edit mode any more: headings, bold, links and checklists draw as you type, only the line being written shows its Markdown, and with the keyboard down the whole note reads rendered. The bar, undo, a list's next item at Enter, drafts and saving on back work as before; a tapped link opens in the phone's browser, and a ticked box does not raise the keyboard (#679).
- **A note takes the reader's text size and page colour.** The note editor has the **Aa** panel; one choice of size and page (Auto, Light, Sepia, Dark) is kept for documents and notes alike (#679).
- **The phone starts without loading the note editor,** which loads when a note opens (#679).

### Added
- **`make luminary TAILSCALE=1` serves the web app to a phone beside the Mac app.** It serves the development backend on its own HTTPS port (8443 by default, `TAILSCALE_HTTPS_PORT`), sets the phone address, checks it answers, and removes only its own port on exit (#678).

### Fixed
- **A pairing QR code always leads to the app that showed it.** With the Mac app and a development web app on one computer, the web app's code sent the phone to the Mac app, which refused it as "not valid"; a code now carries the port Tailscale serves this app on, and Settings shows the command to run instead of a code that cannot work (#678).
- **A phone that cannot reach the computer says so.** Pairing showed only "Failed to fetch" or "Load failed"; it now asks to check that Tailscale is on and connected on the phone (#678).

### Known issues
- **The real-device pass (#657) is not complete.** The live note editor (#679), the note bar and checklist (#672) and the scanner's Cancel (#674) are not yet tested on a phone; Android was last tested before #662; Checkpoint D's measurements are not taken.
- **A numbered checklist item (`1. [ ]`) shows its brackets** in the live editor, on the phone and the desktop alike; the bar writes `- [ ]`, which draws a box.
- **The phone shows no collections;** its library is shelved by favorites and what is on the phone, searchable past 8 documents.
- **The iPhone app is built with the iOS 26 SDK.** App Store Connect asks for iOS 27's, which needs Xcode 27; no GitHub runner image has it yet (#666).
- **No feature's retention effect is reported yet,** as in 0.22.0.
- **Advisories with no fix to take**, as in 0.22.3: orjson, lxml-html-clean (held by justext), KaTeX, and Rust crates under Tauri; chrono (RUSTSEC-2026-0543) has no fixed release.
- **The Windows CI worker exit** (#211, #476) still fails a run now and then; a re-run passes.

## [0.22.3] - 2026-12-26

Pairing a phone from the Mac app, and fixes from the 0.22.0 review.

### Fixed
- **The Mac app shows a QR code for pairing a phone again.** The app starts its backend without a terminal's settings, so Tailscale's Mac app would not answer and Luminary never found the computer's Tailscale name; it now asks Tailscale as a terminal would, and says why when there is no code to show (#673, #674).
- **The phone's QR scanner can be cancelled.** On an iPhone it covered the app with no way back; it now shows a frame and Cancel, and Android's back gesture cancels too (#673, #674).
- **A Markdown file opening with a rule and a "Note:" line keeps its text.** It was read as YAML front matter up to the next rule and dropped; front matter is now stripped only when every line reads as YAML, and the same way however many headings the file has (#646).
- **A title underlined with `~~~~` no longer becomes a section of its own** (#645).
- **An exam's recall answer no longer shows the missing points before the quiz is finished** (#647).
- **Practice cannot start while Quiz me is starting,** which left a quiz building that nobody could reach (#644).
- **A connector with a C-extension dependency installs on Windows.** Its build now gets `ProgramFiles(x86)` and the other build settings; never the SSH agent or git credentials, so a `git+ssh` dependency must be pinned to an https URL or a wheel (#648).

### Added
- **The README explains setting up a phone,** iPhone and Android: Tailscale on both machines, the app, turning on phone access, pairing, and switching to another computer or library (#674).

### Known issues
- **The real-device pass (#657) is not complete.** The note bar and checklist fixed in 0.22.2 (#672) and the scanner's Cancel are not yet retested on a phone; Android was last tested before #662; Checkpoint D's measurements are not taken.
- **The phone shows no collections;** its library is shelved by favorites and what is on the phone, searchable past 8 documents.
- **The iPhone app is built with the iOS 26 SDK.** App Store Connect asks for iOS 27's, which needs Xcode 27; no GitHub runner image has it yet (#666).
- **No feature's retention effect is reported yet,** as in 0.22.0.
- **Advisories with no fix to take**, as in 0.22.2: orjson, lxml-html-clean (held by justext), KaTeX, and Rust crates under Tauri; chrono (RUSTSEC-2026-0543) has no fixed release.
- **The Windows CI worker exit** (#211, #476) still fails a run now and then; a re-run passes.

## [0.22.2] - 2026-12-26

Mobile phase 1, step three: notes on the phone, offline, and a long document's place.

### Added
- **Notes on the phone, online or off.** Write a note on its own or from the section you are reading, see your notes, and edit or delete them; what the phone writes offline is sent when it reconnects, once each (#455, #653, #654, #655).
- **The phone never drops what you wrote.** An edit of a note changed or deleted on the computer meanwhile is kept as a new "Phone copy" note, a delete of a note changed meanwhile is not applied, and unsent notes outlive a revoked or forgotten pairing (#655).
- **The phone reopens a document where you left it, and has its contents.** Contents jumps to any section, offline too, and a long book draws from the place being read instead of rendering every section first (#656).
- **Writing a note on the phone works as in a notes app.** A note opens rendered and a checklist ticks with a tap; writing has a bar at the bottom, over the keyboard while typing, for headings, bold, italic, lists, checklists, quotes, code, links, and an undo that takes back one action at a time; a list carries on at Enter. Past 8 notes, a search finds one by its title or text (#668, #672).
- **The phone reader has a text size and a page colour.** Four sizes, and Auto, Light, Sepia or Dark, kept on the phone; Auto follows the phone's dark mode (#668).
- **A manual's contents page imports with its chapters.** A link to a page that lists 3 or more pages beneath its own path (`omarchy.org/manual/`) brings those pages in as one document, a heading each: one level deep, at most 100, honouring robots.txt, with the sidebar every page repeats removed. Before, only the contents page arrived, and most of its text was the list of links.

### Fixed
- **A note written, edited or deleted on the computer reaches a phone that stays open.** The phone asked for changes only when it started or wrote, so the computer's notes waited for a restart; it now asks on return to the app and every 30 seconds while open.
- **A document's pictures no longer show broken on the phone while they download, or offline.** An image not yet saved named the computer, which refuses a request without the phone's token; it now shows its caption until the phone holds it (#667).
- **Editing a note no longer zooms an iPhone in.** iOS zooms into a focused field under 16px and does not zoom back; the phone's fields are 16px or more (#668).
- **A web link opens in the phone's browser.** Followed in the app, it replaced the app, with no way back on an iPhone (#668).
- **Android's back gesture, or the phone ending the app, no longer loses a note being written.** Back saves and closes the note; text not yet saved reopens after a restart (#668).
- **The iPhone app targets iOS 15.0.** App Store Connect warned that 14.0 is too low (#668).
- **A heading's permalink glyph no longer reaches the imported text.** omarchy.org's aria-hidden `#` read `Boot and login#` on 237 headings of its manual.

### Security
- **Two high-severity front-end advisories fixed.** parse5 8.1.1 (GHSA-wp8c-jm64-5g84, a denial of service on crafted HTML, which rendering an imported document parses) and es-toolkit 1.54.0 (GHSA-mc5p-3gj7-h877) (#664).

### Known issues
- **The real-device pass (#657) is not complete.** On an iPhone (TestFlight build 62), notes created and deleted on the computer reached the phone at once and after a restart, and documents, their note links and web links worked; a large manual took a while to open. The note bar did nothing there and a ticked checklist item would not untick; both are fixed after that test (#672) and not yet retested on a phone. Android was last tested before #662. Checkpoint D's measurements (storage, a long document's first render, a large library's first sync) are not taken.
- **The phone shows no collections;** its library is shelved by favorites and what is on the phone, searchable past 8 documents.
- **The iPhone app is built with the iOS 26 SDK.** App Store Connect asks for iOS 27's, which needs Xcode 27; no GitHub runner image has it yet (#666).
- **No feature's retention effect is reported yet,** as in 0.22.0.
- **Advisories with no fix to take**, as in 0.22.0: orjson, lxml-html-clean (held by justext), KaTeX, and Rust crates under Tauri; chrono (RUSTSEC-2026-0543) has no fixed release.
- **The Windows CI worker exit** (#211, #476) still fails a run now and then; a re-run passes.

### Not exercised in this release
- The phone's conflict copy, contents and saved place ran in tests and the browser build; on an iPhone only opening documents and their links did.
- The note bar and checklist as fixed (#672) ran in Chromium with real touch events (36 checks across notes, the reader and links) and in WKWebView on a Mac, not on a phone.

## [0.22.1] - 2026-12-20

Mobile phase 1, step two: the phone reads what it has opened, offline.

### Added
- **The phone reads your library, and keeps what you open for reading offline.** The list follows the computer's changes; a document's text is saved on the phone the first time you open it and re-checked by ETag after that. A revoked phone deletes everything it saved (#454).
- **A document's images read offline too.** Images the text names are saved with it, and the reader says when one could not be (#454).

### Fixed
- **Cmd+F works in Notes.** The desktop app has no find of its own, so it did nothing there; a note now opens find and replace, and the notes list focuses its search box (#635).
- **A chapter found again under a new id keeps the arm its sections are counted in.** It drew afresh, so the pretest could run in sections the retention comparison counts as off (#627).
- **A recall quiz still opens after its chapter or section is re-detected.** Reading or finishing it returned 404 (#630).
- **With Study on, a second question can no longer start while the first is still being set up.** Two answers could stream into one thread (#629).
- **A pretest no longer opens over the next chapter** when the reader has already scrolled past the one it was drawn for (#628).
- **A highlight, search hit or citation at the edge of bold text no longer shows literal `**`.** Bold against a letter (`**alpha**beta`) lost its closing marker when a mark ended beside it; the mark now moves past the marker when that keeps the bold (#614).

### Known issues
- **Offline reading has not run on a real Android phone or iPhone,** only in tests and the browser build.
- **No feature's retention effect is reported yet,** as in 0.22.0. Notes written offline (#455) follow.
- **Advisories with no fix to take**, as in 0.22.0: orjson, lxml-html-clean (held by justext), KaTeX, and Rust crates under Tauri; chrono (RUSTSEC-2026-0543) has no fixed release.
- **The Windows CI worker exit** (#211, #476) still fails a run now and then; a re-run passes.

### Not exercised in this release
- The attempt-first and pretest fixes (#629, #628) ran in no app and have no unit test; CI only.

## [0.22.0] - 2026-12-19

Pedagogy, measured: study features are judged by what you remember a day later.

### Security
- **Installing a connector no longer hands it your API keys.** `uv sync` ran with the backend's whole environment, so a dependency's build script could read a provider key set in Docker's `.env`; it now gets what a connector run gets, plus uv's own settings (#560).
- **Deleting a note removes its text from stored retry responses.** A write sent with `Idempotency-Key` kept its response, note text included, for 30 days after the note was deleted; the key stays, so a retried write is still not run twice (#561).
- **The connector SDK's client keeps a login on the site it was given for.** A redirect to another scheme, host or port drops `Authorization`, `Cookie` and `Proxy-Authorization`, and a redirect from https to http is refused (#562).

### Added
- **Study features are judged by what you remember a day later.** Each section is put at random in a feature's "on" or "off" arm, and `GET /study/retention/{feature}` compares recall at the first review a day or more after a card was first seen, with no number below 30 cards per arm; `GET /study/retention/check` shows whether the comparison finds effects where none exist (#627).
- **A few questions before you read a chapter.** Opening a chapter you have not practised may ask three of its questions first: guess, then see the answer and its quote. Guessing first helps even when the guess is wrong; nothing you answer changes a card's schedule (I-91). Half the chapters, drawn at random, ask nothing, so `GET /study/retention/pretest` can show whether it helps you (#628).
- **Study in the reader's Ask: your answer first.** With Study on, a question about the section you are reading may hold Lumen's answer until you try your own, with the cited passage as a hint; the answer is one tap away. Half the sections, drawn at random, answer at once, so `GET /study/retention/attempt_first` can show whether trying first helps you (#629).
- **Quiz me on a chapter, in your own words, in every engine mode.** A chapter's Practice panel in the reader asks new questions, each graded against its passage by the teach-back grader; text pasted from the passage or the question earns nothing (I-92). Some sections are held out to measure whether quizzing helps, and the quiz says so. Multiple choice stays Cloud-only, with no screen (#630).

### Fixed
- **A Markdown file with a long numbered list is divided at its headings, not its list items.** A quiz or a checklist could win over the headings, so the document became one untitled section and a section per question (I-90).
- **Diagrams, code, lists and tables survive in a Markdown file with few or no headings.** With no heading, one, or underlined ones, every fenced block was dropped on import, Mermaid included. A diagram above the first heading, and lines that several diagrams or listings share, were dropped too. A file imported before keeps the old text until it is re-parsed (I-90).

### Removed
- **"Quiz me" in Ask no longer swaps the answer for a generated question.** Study replaces it; the phrase is now answered as a question (#629).

### Known issues
- **No feature's retention effect is reported yet.** The comparison needs recall at a review a day or more later, and at least 30 cards per arm; until then it shows no number.
- **The phone app still pairs and shows the desktop's version, nothing more.** Reading cached documents (#454) and notes written offline (#455) follow.
- **Advisories with no fix to take**, as in 0.21.0: orjson, lxml-html-clean (held by justext), KaTeX, and Rust crates under Tauri; chrono (RUSTSEC-2026-0543) has no fixed release.
- **The Windows CI worker exit** (#211, #476) still fails a run now and then; a re-run passes.

### Not exercised in this release
- The pretest, attempt-first and recall quiz together in the desktop app: each ran with a real model on its own branch, and the merged build passed CI only.

## [0.21.0] - 2026-12-17

Mobile phase 1, step one: a phone pairs with the desktop over Tailscale.

### Security
- **Another machine reaches Luminary only over HTTPS.** A request from beyond this computer that arrived over plain HTTP is refused before its token or pairing code is read; before, both crossed the network in clear. Serve it with `tailscale serve`. A server reached over plain HTTP on a LAN stops answering other machines (#535, I-87).
- **Compose reaches your tailnet through a Tailscale container beside the app** (`make docker-run-tailscale`). The app shares its network, so the relay arrives from 127.0.0.1 and nothing is published or trusted more widely (#608).
- **A paired device loads images, audio and files through ten-minute signed links** (`POST /media-links`), since a page cannot send its token for them. A link reads only its own path, and revoking the device voids it at once (#535, I-89).
- **Dependencies with published advisories updated:** DOMPurify, React Router, cross-spawn, Vite, zod, filelock, soupsieve, multidict, Mako, Pygments, OpenTelemetry, and the Rust crates cookie, serde_json, tokio, url and rustix. Those left are listed under Known issues.

### Added
- **Reach the desktop app from your phone over Tailscale.** Settings > Devices takes this computer's `ts.net` name; until it is set nothing beyond this computer is answered. A pairing code then comes with a QR code of the address and the code, and the app keeps its port across launches so `tailscale serve` stays pointed at it (#535).
- **Settings > Devices reads Tailscale on this computer.** It offers the computer's name to turn phone access on in one click, says whether HTTPS certificates are on and whether `tailscale serve` forwards to the app, and gives the step that fixes each (#535).
- **A phone pairs with `make dev` too.** The phone app asks under `/api`, which only a production build served; `make dev` refused its pairing as "Requests from another machine need a paired device's token" and now answers `/api` as an alias (#535).
- **The phone app pairs by scanning that QR code**, or by the address and code typed in, and keeps its token in the phone's keychain. The server answers CORS for the phone app's origins only; every request from it still needs the token (#535).

### Fixed
- **Bold text in a web article no longer shows as literal asterisks in the reader.** Adjacent bold runs, spaces inside a bold run, and quotes inside one against a word were written as Markdown that does not open emphasis; a page imported before keeps the old text until it is re-imported (#610, I-88).

### Known issues
- **The phone app pairs and shows the desktop's version, nothing more yet**, and is not among the release downloads: Android builds come from CI, the iPhone through TestFlight (`docs/phone-testing.md`). Reading cached documents is 0.21.1 (#454), notes written offline 0.21.2 (#455).
- **Advisories with no fix to take:** orjson has no fixed release (it is reached only through LangChain and LangGraph internals, not request parsing); lxml-html-clean's sanitizer bypass needs justext 5 (it is used only to extract plain text); KaTeX's fix is a breaking release, and applies only where a prototype is already polluted; several Rust crates under Tauri are marked unmaintained.
- **Open security follow-ups from 0.19.0's review** (#560, #561, #562), and the Windows CI worker exit (#211, #476), as in 0.20.0.

### Not exercised in this release
- The iPhone app on a real iPhone: it builds and opens on a simulator in CI, and the TestFlight upload has not run.
- Pairing was checked on a Moto G (Android) against `make dev` over a real tailnet: scan, keystore across restarts, Forget, typed codes, revoke, turning phone access off, an expired code. The bundled desktop app's own pairing over a real tailnet was not.

## [0.20.0] - 2026-12-04

Study refreshed, and one design system across the app.

### Added
- **A new Study home.** Today's reviews and new cards with a time estimate, Recall and Explain, and shelves for every collection and book with their due, new and mature counts. A book opens on its chapter map; Manage cards keeps the deck tools (#576).
- **Quizzes, written from your own documents (backend, Cloud mode only).** Code chooses the sentence each question tests, a wrong option the document states is dropped by an entailment model, and the model that wrote a question never judges it (I-85). A miss resets the card the question tests; a right answer never extends one (I-84). The screens follow (#572).
- **A narrow window gets a bottom tab bar** and keeps only what a phone-width screen needs: no side rails, desk tools or host warnings (#580).

### Changed
- **One colour, type and corner scale for the whole app.** Light and dark come from one set of role tokens: Luminary indigo for primary actions, 8px corners, one focus ring, and right and wrong answers told apart by contrast and under the three common colour blindnesses, not by hue alone. Every main screen uses them (#568–#606, I-86); `docs/design-system.md` describes them.
- **Removing an API key, or uninstalling or disconnecting a connector, asks first** (#597).
- **Upload and connector dialogs keep keyboard focus inside them, and the collection tree is reachable by keyboard** (#583, #584).

### Fixed
- **Chapter cards are checked for factuality**, by the same separate judge that checks generated cards, when one is configured (#575).
- **A teach-back pass must credit something you said.** The local grader copied the card's answer into "correct points", so an unrelated explanation scored 100; a correct point now counts only when your explanation shares its content (#575).
- **A card nobody has reviewed is no longer "due".** Generated cards were written due at once, so the dev library showed 1,258 due where 91 reviews were; a session now takes due reviews and up to a daily number of new cards (10 by default, set in Settings), while a chosen book, chapter or collection takes its own (I-83). Archived and held cards are neither.
- **An imported space opens its books.** A restore kept each document's absolute path from the machine it was exported on, so EPUBs and PDFs in an imported space failed to load ("Could not load chapters"); a restore now points each path at the file in the new space's own folder. `app.scripts.library_snapshot rebase` repairs a space imported before (#588).

### Known issues
- **Practice-panel cards are below the quality bar** (#330), and **follow-up questions still retrieve on their literal wording** (#322); both move after mobile phase 1.
- **Open security follow-ups from 0.19.0's review:** a deleted note's text can survive in a stored retry response (#561); the connector SDK client forwards login headers across redirects (#562); a connector install passes the backend's environment to `uv sync` (#560).
- **On Windows CI a test worker still exits mid-run now and then** (#211, #476); a re-run passes.

### Not exercised in this release
- The quiz screens do not exist yet; the quiz backend is exercised by tests and evals only.
- Pairing a phone and reading on it: these are 0.21.x.
- Evals beyond the teach-back ordering eval and the chapter-card judge run in #575.

## [0.19.0] - 2026-11-24

Components separated for mobile: the server a phone will sync from, and the phone's shell.

### Added
- **A change feed a paired client syncs from.** `GET /changes` pages every note and document write by an (epoch, seq) cursor, recorded by triggers in the writing transaction, so bulk and raw writes are seen too; a restored library starts a new epoch and its clients resync (#450, I-81).
- **A write a phone retries happens once, and an edit never overwrites a newer one.** Note create, edit and delete and a card review take an `Idempotency-Key`; a note edit that names its revision is refused with the current note once another edit got there first (#451).
- **A document's sections revalidate and arrive compressed.** The section content routes send an ETag and gzip: DDIA's first 40 sections, 130 KB plain, 43 KB gzipped, nothing on revalidation (#452).
- **A card's schedule is an append-only log.** Every review records what the scheduler produced, every other schedule change is logged by trigger, and nothing deletes it; upgrading writes one baseline row per card and moves no due date (#453, I-82).
- **The phone's shell.** A separate mobile entry and Tauri crate (Apache-2.0, no backend), built for Android in CI; it accepts only an https server beyond loopback. Pairing and reading arrive in 0.20.0 (#448, #449).
- **Connectors: protocol 2 and SDK 0.2.** A connector can declare a folder or account source and list it (provisional until the folder source); `luminary-connector new / run / validate` starts, runs and checks one without a Luminary checkout; every public connector moved onto it with its bundles byte-identical (#541, #542, #543).
- **The shipped Rust crates are checked against the licence policy**, the phone's under a stricter key no desktop exception covers (#534).

### Security
- **A paired device can do only what a phone needs.** Its token reads the library, writes notes and records reviews, and asks with the computer's own model, never one it names or web search; settings, setup, connectors, the blog, admin, every delete but a note's, spaces and devices answer only to Luminary on the computer itself; a note a device deletes reaches the change feed (#451). Before, a token reached nearly every route, including the one that switches answers to a cloud key. Devices paired earlier keep exactly those three permissions (#532).
- **One address can no longer void the pairing code by guessing.** It gets four attempts in any five minutes, one fewer than voids a code; an IPv6 address counts by its /64 (#532).
- **An uploaded file can no longer run script as Luminary.** A note image keeps only an image extension, and stored images are served so that opening one directly runs nothing.
- **A server behind a reverse proxy on the same machine no longer treats proxied requests as its own.** A request carrying a forwarding header needs a device token, and with `LUMINARY_ALLOWED_HOSTS` set so does one naming another host. A proxy that rewrites `Host` to loopback and forwards nothing (nginx's default) is not supported.

### Fixed
- **A card you are learning now graduates when you answer Good.** Every review restarted the card at its first learning step, so Good, Good kept it in learning and only Easy moved it on; the dev library had 88 cards stuck in learning and 3 in review. The step is now kept between reviews. On upgrade, a learning card whose last study-session review was Good resumes at the second step and every other learning or relearning card at the first; no due date changes until the card's next review (#533).
- **An answer still arriving when you leave a document is there when you come back.** Returning reloaded the conversation from the server, which saves the answer only once it finishes, so the question showed alone. A question left without an answer, from a closed app or an engine that stopped mid-answer, now offers Retry (#539).

### Known issues
- **Practice-panel cards are below the quality bar** (#330), carried to 0.20.0.
- **On Windows CI a test worker still exits mid-run now and then**, always in a test that runs ingestion in-process (#211, #476); a re-run passes. No user-facing symptom is known.
- **The connector SDK is not on PyPI yet** (#438); connectors install it from GitHub by commit.

### Not exercised in this release
- A phone: the Android shell is built in CI, never run on a device. The change feed, idempotent writes and the schedule log are exercised by tests and on a copy of the dev library, not by a client.
- Evals were not run; nothing in this release touches retrieval, answers or card generation.
- iOS, and a server behind Tailscale (the transport design is on #535, built in 0.20.0).

## [0.18.2] - 2026-11-21

### Fixed
- **Quiet background work is quiet again on a two-slot Mac.** Enrichment ran two model calls at once, and a new book's first chapter cards were never paced, so one 31-page PDF kept the GPU 96% busy for nine minutes. Unattended calls now run one at a time and rest as long as they ran; the first chapters still go first (#527).
- **Saving an API key while macOS asks for keychain access no longer freezes the app.** The keychain call ran on the backend's one event loop, so every request waited until the prompt was answered or the app was quit (#525).
- **The reader's text-size button no longer covers the first line of a notice above the text** (#526).

### Known issues
- **Practice-panel cards are below the quality bar** (#330, 0.19.0), as in 0.18.0.
- **The connector SDK is not on PyPI yet.** Connectors install it from GitHub, which works; publishing waits on the PyPI project's trusted publisher (#438).
- **On Windows CI a test worker still exits mid-run now and then**, always in a test that runs ingestion in-process; #528's first run lost one. No user-facing symptom is known (#211, #476).

### Not exercised in this release
- None of the three fixes ran in the bundled desktop app. Quiet background work was checked by tests and by replaying the reported ingest's 131 call durations through the admission gate, not by a real ingest; the keychain fix by a stand-in keyring that blocks like a prompt; the notice layout in Chrome at 1400x900 only.

## [0.18.1] - 2026-11-19

### Added
- **Spaces: keep several, switch from the sidebar, move one to another computer.** A space is a whole library of its own. Name and colour spaces (personal, work, the kids'), switch from the tile atop the sidebar, and export one into iCloud Drive, Dropbox, Google Drive, OneDrive or Box, where the other computer lists it for import. An import is checked file by file; the two copies do not sync.

### Fixed
- **A technical document keeps the levels its source states.** A chapter whose sections are titled "Part 1", "Part 2" stays above them instead of below, and a PDF's "4.1" sits under its "4"; a heading's "Part N" or "1.1" mark sets its level only in a source with flat or missing levels. Existing documents change when re-imported (#516).
- **A cloud provider that refuses calls no longer leaves a document looking enriched.** A rate limit or an overloaded provider is asked again after the delay it states; a used-up quota is named as one, never as "unreachable", and is not sent to a local model a CPU-only server does not have. A document left without summaries or chapter cards says why in the reader (#514).

### Known issues
- **Practice-panel cards are below the quality bar** (#330, 0.19.0), as in 0.18.0.
- **The connector SDK is not on PyPI yet.** Connectors install it from GitHub, which works; publishing waits on the PyPI project's trusted publisher (#438).
- **On Windows CI a test worker exits mid-run in about 1 run in 7**, always in a test that runs ingestion in-process. A 20-run soak lost 3; the test timeout is ruled out as the cause. No user-facing symptom is known (#211, #476).

### Not exercised in this release
- A CPU-only server building an enriched library with a paid cloud key (0.18.0's carried gate item): no paid key was available. #514 was tested against Gemini's recorded refusal bodies, not a live provider.
- Spaces in the Windows and Linux desktop shells, and an export carried to a second computer through a real sync service; the macOS shell was run with export, import and removal.

## [0.18.0] - 2026-11-18

### Added
- **A note's pasted snapshot can be annotated.** Click the image, or the highlighter on its block in the live editor, to highlight, draw, add arrows or text over it in Excalidraw. It keeps its display size, and the original stays in the scene, so annotations reopen for editing.
- **A server can answer other machines, behind device tokens.** Set `LUMINARY_ALLOWED_HOSTS` to the names it serves, and every API request from another machine needs a paired device's token, whatever its headers say; mint a code with `docker exec <container> python -m app.scripts.pairing_code`. Unset, the server stays loopback-only (#511).
- **Books published as web pages, and public Confluence wikis, import as one document each.** The catalogue lists two more connectors: HTML book (the Rust book, the Python tutorial: each page a section, in reading order) and Confluence (a page and every page under it, in tree order). Each lists only sites whose terms were read (#348).

### Changed
- **YouTube is a connector you install, and O'Reilly is no longer built in.** Settings → Connectors installs the YouTube connector from the catalogue in one click (its licence and YouTube's terms shown first); without it, a pasted YouTube link says so, or import the talk's audio or video file. Videos and books already in the library open, cite and re-import as before. The core no longer ships yt-dlp or curl_cffi (#467).
- **A connector's sign-in, choices and settings come from the connector itself** (#436), and connectors install from a catalogue pinned by checksum, fetching their installer on request (#437).

### Fixed
- **An EPUB or an imported book stored every heading at one level, and a Note box as its own section.** Sections now nest as the book does (chapter, part, section, subsection), from its structural markup where it has it and its heading tags otherwise; a bundle's pages sit under the level the connector gives them; and a heading inside a note, tip, warning or sidebar stays in the section it was written in. The Rust book's study topics went from 539 headings to its 23 chapters, AI Engineering lost 58 Note/Tip/Warning sections, and no text was dropped. Documents already stored pick it up when re-imported.
- **A Docker install with its API key in `.env` could not switch to the cloud.** Settings asked for a key the app already had and sent, and refused to save cloud mode; it now counts the environment key as routing does.
- **Ask answered "the context does not contain this" for two core chapters of the Rust book.** Comparing two ideas inside one book searched for the topic alone ("difference"), because both ideas resolved to that book; each side now keeps its name unless its documents tell it apart. And a question whose "they" pointed back at its own subject ("what problem do they prevent") was rewritten into a different question; a rewrite that drops any of the question's words is now refused (#490).
- **Pasting into a note lost its formatting: a web table arrived as tab-separated text.** Pasted HTML now becomes markdown (tables, lists and tasks, headings, code with its language, links, math, Google Docs bold and italic), and what is copied from a rendered note, including formulas, diagrams and note links, pastes back as its source.
- **Pressing Escape in the diagram editor threw the drawing away.** Excalidraw uses Escape to finish a text box; the dialog now closes only on Cancel or its close button.
- **The installers shipped AGPL-3.0 PyMuPDF and ebooklib as an Apache-2.0 app, with no third-party notices.** Every bundled package's licence now ships in `licenses/THIRD-PARTY-LICENSES.txt`, builds are stated as AGPL-3.0, and About links to the running version's source; staging fails on a package without a notice (#378).
- **The notices left out the shell's Rust crates, the C libraries inside the bundled Python, and the Go modules inside Ollama.** All three are now listed with their texts, and llama.cpp's licence is taken at the version Ollama builds rather than its latest (#378).
- **On Windows, the first start downloaded a tokenizer file from OpenAI's servers, and could not start offline.** litellm's Windows package ships the file with Windows line endings, so its checksum failed; the installer now ships the exact file the tokenizer expects.
- **A Project Gutenberg text without chapters kept the site's licence as part of the book.** On *The Fall of the House of Usher*, 60 of 118 stored paragraphs were Gutenberg's header and licence, searchable and open to card writing; text outside the START and END lines is now dropped on every path.
- **A Gutenberg book whose START or END line wraps onto a second line kept its licence.** *The Adventures of Sherlock Holmes* stored 17,676 characters of licence in its last story and the header as an untitled first section. A marker now runs to its closing `***`, but never past a blank line.
- **Plain-text books lost part titles and chapters.** Gulliver's chapters read "CHAPTER I" four times with no voyage named, Sherlock's first story was missing, and Meditations and Gatsby were cut into fixed-size windows instead of their Books and chapters. Part titles are kept and name repeated chapters, "THE FIRST BOOK" and a bare "II" are chapter marks, and transcripts split by divider lines keep their parts (#334). Documents already stored pick up the parsing fixes when reprocessed.
- **A document finished within a few minutes of starting the app could be summarised twice.** The startup repair took its deferred summaries, still being written, as lost and wrote every section again; it now leaves a document whose own pass is running.
- **On a busy machine, a document's section summaries could fail with "database is locked".** Ten summaries wrote at once and waited out SQLite's lock timeout behind each other; they now write in turn.
- **On a busy Windows machine, `uninstall.ps1` could miss a running backend and delete its venv.** It timed a 1 s connect to :7820; it now asks Windows for a listener on the port, as `uninstall.sh` does with `lsof`.
- **A chapter's cards could vanish from it, and be written a second time, when chapter detection changed.** Cards and written chapters are stored by a chapter's first section, and chapters are found again on every read. A stored id now finds the chapter that holds its section, for the chapter list, practice, and what is left to write (#480).

### Known issues
- **Practice-panel cards are below the quality bar.** On two rated runs, 38% and 42% of cards were kept and correct against a bar of 60%, mostly thin answers and questions that need the passage in view; chapter cards written at import are not affected (#330, 0.19.0).
- **A server running cloud-only stores a document as complete when its provider refuses every call**, with no summary or cards and no error shown; a rate limit is reported as "unreachable" (#514, 0.18.1).
- **The connector SDK is not on PyPI yet.** Connectors install it from GitHub, which works; publishing waits on the PyPI project's trusted publisher (#438, 0.18.1).
- **In a technical book's chapter whose parts are titled "Part 1", "Part 2", the chapter heading nests under its own parts** in the contents list; its sections nest correctly (#516, 0.18.1).
- **On Windows CI a test worker exits mid-run in about 1 run in 7**, always in a test that runs ingestion in-process. No user-facing symptom is known (#211, #476, 0.18.1).

### Not exercised in this checkpoint
- A CPU-only server building an enriched library with a cloud key: neither available account could complete it (no credits; a free-tier key). Carried with #514.
- `make eval-all`, `eval-notes`, `eval-summary` and `eval-flashcards` against Checkpoint B's rows; `make smoke` against the bundled app on Windows; the cloud arm of `make measure-ttft`; a first install on a Windows or Linux machine that has never seen Luminary, other than the installers workflow's own install and launch.

## [0.17.0] - 2026-10-28

### Added
- **Study topics can be reviewed all at once**: "All chapters" takes the top 1, 2, 3 or 5 questions from every chapter, due and weakest first, writing them for a chapter that has too few.
- **A library can be saved to one archive and restored as a new library** (`python -m app.scripts.library_snapshot`). Stored API keys and paired devices are left out of the archive; a restore refuses an archive from a newer version or a different embedder.
- **A library's vectors can be rebuilt from its database** (`make reembed`, with the app stopped). A run killed midway resumes where it stopped; the replaced vectors are kept as `vectors.previous`. It drops vectors left behind by deleted notes and images, and the unused type field older chunk tables carry.
- **The note panel beside a document shows the editor's keyboard shortcuts** (keyboard button, or ⌘/ / Ctrl+/ in the editor), inline rather than over the document. ⌘⇧E / Ctrl+Shift+E wraps the selection in inline math.
- **An EPUB reopens at the paragraph where reading stopped, and can hold one bookmark,** as a PDF does. Chapters run to 20,000 words, so the place saved is the block on screen, not the chapter.

### Fixed
- **A document added while the app was still downloading its embedding model was marked ready, but search could not find it.** The load read the half-downloaded model and failed, and ingestion carried on past the failure. A load now waits for the download, and a failed embedding marks the document failed.
- **The Windows and Linux installers did not build after the torch upgrade.** Its license notices nest up to 196 characters deep, past the 190 a Windows install path leaves; they now ship as one archive. Its new C++ test executables failed the AppImage bundler and are no longer staged.
- **Studying one chapter could ask about the whole book.** A chapter whose heading lost its trailing colon on display matched no section, and generation read every chapter instead; a chapter is now named by id, and one that cannot be found is an error.
- **A card showed another chapter's passage and counted towards that chapter.** Every card from one generation run was filed under the run's first chapter: 551 of 2,103 cards in a test library. Cards are filed by the chunk their quote is in, stored cards are moved at startup, and the source panel shows the card's own quote.
- **Questions said "according to Chapter V"**, a label the card never shows. Such questions are refused and the model is asked for brief context instead.
- **The Gita's chapters were headed with their first speaker** ("CHAPTER V — Arjuna."), and cards credited Krishna's words to Arjuna. A speaker's name that runs straight into the speech is no longer read as a subtitle; existing documents pick this up when reprocessed.
- **A second library shared the first one's engine settings.** Engine mode, model picks and background pacing are now each library's own; API keys stay in the keychain and the default library, whichever library saves them (#389).
- **The "database is locked" report could name a writer in another library** as the lock holder. It now names only writers on the refused write's own database.
- **Finishing a chapter's practice left the reader at the last card's source** rather than where you were reading. It now returns to the section you had read to, or to the view you practised from (#231).
- **A story collection, a treatise or a long essay with a few titled sub-sections could be stored as a reference manual**, and chunked as one: re-measuring a test library made The Adventures of Sherlock Holmes, Hegel's Philosophy of Mind and a 5,200-word policy essay references. Bare numerals no longer count as titles, and sub-sections make a reference only when they come every page or two (#385).
- **A novel, scripture or political essay could be measured as technical.** With the default local model, The Adventures of Sherlock Holmes, the Federalist Papers and the Gita were, and Moby-Dick was judged from its contents page. On 58 documents held out from tuning, 54 were measured right before and all 58 after. Documents already stored keep their subject until reprocessed (#381).
- **Every article imported by link, and every document stored as a technical type, was taken as technical without being read.** Its subject is now asked like any other's; a copy of the Federalist Papers stored as a technical book reprocesses as general. Of 33 such documents in a test library the other 32 stay technical. Each costs one more local model call at import (#223).
- **On Linux, an NVIDIA card could sit unused after installing the .deb** where the driver shipped without a Vulkan loader. The package now recommends `libvulkan1`, which apt installs with it (#355).
- **A web import dropped half an article whose sections sat in a container named for a sidebar**, and reported the import complete: andymatuschak.org/prompts kept 5,929 of 13,065 words. A furniture-named element that holds section headings and a quarter or more of the article's prose, mostly not links, is kept (#354).
- **A numbered poem inside a story became the story's chapters**: *The Fall of the House of Usher* was stored as six sections named after stanzas of "The Haunted Palace". Numerals a few lines apart in a small share of the text are stanzas, not chapters (#357). Existing documents pick this up when reprocessed.
- **The Linux installer failed with "held broken packages" on a machine whose package lists were days old.** It now refreshes them once and tries again (#358).
- **The banner for a model split between graphics card and processor said indexing, search, transcription and the learner record would be slower.** None of them runs on the local model; it now names only the work that does (#356).
- **Math in an Ask answer showed as text, such as "Mean ((\mu))" and "[ f(x) = … ]".** Models write TeX between `\(` `\)` and `\[` `\]`; answers, summaries, explanations and cards now render it. Notes and document text still read those as escaped brackets.
- **Adding a claude.ai doc by link stored a 5-word document titled "Claude Artifact" and reported success.** Such a link is now refused with a pointer to export and upload, and any link whose page has under 50 words of text is refused instead of stored.
- **Inline math such as `$x = y + z$` showed as raw text in the note editor**, though the preview rendered it. It renders as you write, and its source is highlighted on the line being edited and in the split view's editor.
- **The EPUB reader dropped footnote markers, subscripts, equations, definition lists and table captions.** One chapter of an O'Reilly book lost 85 markers and 19 equations; they render now, equations as MathML. Chapter titles keep their spaces ("Chapter 1. Introduction"), inline code shows no backticks, and links into other chapters open them.
- **A summary could show raw LaTeX such as `{\texttt{BERT}}`.** A summary using LaTeX that its source never used is no longer saved: a background one is asked for again, and a refresh keeps the summary already there.
- **The reader did not save where you were in a document opened fresh**, so it offered no resume, and a book's later chapters never got their questions written. Chapter backfill follows the saved position (#231). The position now comes from the section the Read view shows. In Chrome and in the Linux app, reading into a book's later chapters had saved nothing; it now saves the chapter the reader stopped on.
- **Reading in the PDF or Book View erased the saved section** until the Read view saved one again, and chapter backfill follows that section. Every view's place is now saved together, starting from the place already saved.
- **Following a citation from Ask saved the cited passage as where you were reading**, and so did a search hit, a highlight, a contents entry or a link; the resume offer and chapter backfill then followed it. Only your own scrolling or paging moves the saved place now: a jump moves the view until you scroll on from it.
- **On a network whose only proxy is a setup script (PAC), the first run said "No internet connection" and stopped.** It now names the Windows setting that fixes it, as a failed model download already did. Verified on Windows Server 2022 with a PAC script as the only way out; with the manual proxy it names, the first run completes (#155).
- **A plain-text book could store chapters out of order or under the wrong name.** Sections that share a number are no longer merged unless they are neighbours. Frankenstein's opening Letters had been stored after Chapter 24, and Gulliver's four Parts had collapsed into 12 chapters; across 41 local books, misplaced paragraphs went from 1,040 to 0. Text before the first heading is kept now, and a sentence is no longer read as a heading, so the Federalist Papers parse to their 85 papers instead of 8 sections (#332, #333). Existing documents pick this up when reprocessed.
- **A question picked from the suggestions could be answered from the model's general knowledge under the document's source chips.** Suggested questions are now answered from the documents only. On 11 factual questions, three runs each, general-knowledge answers went from 7, 7 and 6 to none (#66).
- **A library-wide chat answer could read a document's summary of another mode as its executive summary** when the two were written at the same instant. Only executive summaries are served now.
- **Re-indexing a document's entities dropped its book and chapter names from keyword search.** The re-index writes the same rows ingestion does.

### Changed
- **Upgrading removes the stored document type.** A document's kind already came from its measured shape and subject; on a 70-document test library none changed, and every card, note and section was kept. A linked PDF or an O'Reilly book now has its subject read rather than assumed technical (#223).
- **People and places no longer become tags on technical documents**, which turned speakers' roles and mis-heard words into tags ("boss", "web", "claude" as a person). Narrative, historical and other non-technical documents keep them, now decided by the document's measured subject rather than its upload type (#223).
- **A PDF or EPUB opens where reading stopped, not on its bookmark.** The bookmark is one click away in the toolbar.
- **A document's type in the library now comes from what was measured about it** (its format, shape and subject), not from the type chosen at upload. Cards, the filter chips and the reader show it; 9 of 69 documents in a test library changed label. Changing a document's type from its card sets that shape and subject, and a reprocess keeps the choice instead of measuring it again (#223).
- **Search and chat filter by the same type the library shows** ("my notes", "the meeting"), and the word "article" no longer narrows a search: it had reached every technical book and read "Article 4 of the treaty" as a type (#223).
- **A type picked at upload is kept like one picked from the card.** Its shape and subject are laid over what was measured, and later reprocessing keeps them. A detected type is only shown, never sent, so an upload left on "Detect automatically" stays measured (#223).
- **The suggested questions shown without a model now follow the document's measured subject, not keywords in its title.** A technical textbook stored as a book no longer gets "what motivates X throughout the story?", and a journal no longer gets story questions; 10 of 69 documents in a test library changed template. A new auto-collection is named for the type the library shows ("Kubernetes-Technical", not "Tech_book") (#223).
- **The documents API no longer carries `content_type`.** Responses, the list filter, `/documents/facets`, `PATCH` and the upload form use `kind` alone, which the app already did; a client still sending `content_type` on upload now has it ignored, so the document is classified (#223).
- **No SQL runs outside `repos/` any more**: the retriever, the chat runtime, the ingestion and concept workflows, the maintenance scripts and startup followed the routers and services (79 statements to 0). Retrieval scores are unchanged on one library.

### Security
- **Images inside imported documents are decoded by Pillow 13.0.0**, past decoder memory-safety advisories in 12.1.1 that a crafted image in a PDF, EPUB or web page could reach. Extraction from six library documents gave the same images, pixel for pixel.
- **The backend's TLS roots, web server and upload parser are past their open advisories**: certifi drops the compromised emSign intermediates, and starlette 1.3.1 (with FastAPI 0.133.0) and python-multipart 0.0.31 fix request-handling bugs.
- **Diagrams are sanitized by DOMPurify 3.4.17**, past one critical and four lower advisories in the 3.4.13 that mermaid pulled in. Mermaid's string-mode calls did not appear to reach them.
- **The local models load through transformers 5.10.2, torch 2.13.0 and sentence-transformers 5.6.0**, past model-loading advisories that include a `trust_remote_code` bypass. Embeddings, reranker scores, entities and transcripts are bit-identical to before on library text.

### Known issues
- **Saving a note can be refused at once with "database is locked"** while another write is in progress, although the app waits up to 5 seconds for a lock. Seen only in the test suite on CI, mostly on Windows, and the code path that causes it is not yet found (#211).

## [0.16.2] - 2026-10-19

### Added
- **Dictation can use a larger speech model than audio import: Whisper `small` or `large-v3-turbo`, chosen when Speech to text is installed or in Settings.** The `base` model it shared with import misheard accents ("Keepable" for "Capable").

### Fixed
- **A chat answer could loop on one list of words for minutes and be saved that way** (63,391 characters from qwen3.5:4b for a short story). A verbatim loop now ends the answer after its first copy, says so under the answer, and closes the call so the model stops generating (#323).
- **A YouTube import showed no progress while it downloaded, transcribed and corrected the audio.** The download is now the job's first stage, and each long stage reports how far it has got. Audio is stored as 16-bit FLAC instead of WAV, with the same samples: 1.03 GB became 159 MB on an 89-minute talk (#309).
- **Dictating into a note always added the text at the end.** It now lands at the caret, kept to one line so a list item or table row stays intact.
- **Finishing a focus timer earned no XP, and the Study Habits focus stats and the two focus achievements stayed at zero.** They read a second focus-session table the timer never wrote; one library had 194 completed pomodoros and none counted. There is now one record, and timers finished from here on earn 20 XP each.
- **Ticking a source document on a note left it "Standalone"**, so a note detached by deleting its book could not be reattached. Its document now follows its sources.
- **A note open in the reader's panel had no way back to the document's notes or on to the next one.** It has "All notes" and previous/next now, and opening a note with two source documents no longer drops one.
- **A markdown book's study topics listed every heading in it** (241 for *Dive into Deep Learning*, against its 7 chapters). The technical-book chunker stored every unnumbered heading at one level; headings keep their own level now. Existing documents pick this up when reprocessed (#307).
- **Cards for a technical book could quiz its preface and contributor list, and a novel's cards skipped any section named like "Indexing".** Front and back matter are now recognised from the sections themselves, for every kind of document (#252).
- **A story could be classified as an essay from one reflective passage**, and get technical card prompts. The register is now a majority of three passages from the body (#286).
- **A document classified as a conversation had sections with no text to practise from**, so it never got chapter cards (#286).
- **A library card showed the summary written from a book's opening chapters**, not the one ingestion rewrites once every section is summarised, and retagging such a document added nothing. Both now read the newest summary.
- **A flashcard search inside one section returned cards from every section** whenever its words matched only part of a word, because the fallback search dropped the section filter.
- **Library-wide suggested questions could be drawn from a deleted book's summary**, or from an older summary of a book alongside its current one. They now use the current summary of each book still in the library.
- **A cloud chat model the provider no longer offers showed only `litellm.NotFoundError: GeminiException - {` on the setup screen.** It now shows the provider's reason and points to Settings, and is no longer mistaken for a local model to install.

### Changed
- **No API route runs SQL of its own any more**; every query is in `repos/`, ahead of the library scope 0.17.0 adds to each of them. The engagement, progress, notes, document-tagging, goal, export, collection-health, flashcard, mastery, clustering, Feynman, document-deletion, flashcard-search, enrichment-worker, image, pomodoro, tag-normalizer, suggestion, tag-merge, flashcard grounding, repair and audit, study assembly, scope resolution, objective tracking, concept, reference, section-summary, FSRS, deck-health, chat, time-on-task, recommender, eval-dataset, search, settings, activity and tag-graph services followed: every service but the two on the retrieval path. No behaviour change beyond the two fixes above.

## [0.16.1] - 2026-10-15

### Added
- **Mod-Shift-C turns a list item into a checkbox and back in the note editor** (#301).

### Changed
- **Deleting a document keeps its notes.** They stay as standalone notes unless "Also delete my N notes" is ticked, and each note in the reader's Notes face now has its own delete (#303).

### Fixed
- **The upload dialog sat on "Uploading..." for about 40 seconds on a large PDF.** Type detection now runs in a child process killed on timeout; on an 81 MB PDF the ingest request went from 42.3s to 0.44s (#304).
- **One figure the vision model timed out on failed the whole figure job**, so about 195 figures of a 206-figure PDF were never read. That figure is now skipped and retried by the next job (#302).
- **Card source checks refused real quotes from markdown and PDF books** because of emphasis, links and line-break hyphens (#305).
- **PDF words broken across a page, column or figure stayed split** ("poten- tially"). On one book, split words went from 24 to 8; existing documents pick this up when reprocessed (#305).
- **A chapter card could pass with an answer that restated its own evidence.** Such cards are now refused (#290).

## [0.16.0] - 2026-10-14

### Security
- **A web page in any browser tab could drive the backend.** A form post or a plain fetch from another origin needs no CORS preflight, so it ran. A request from any other origin, another localhost port included, now needs a paired device's token; the app itself needs none (#260).

### Added
- **Pair a device with a one-time code.** Settings > Devices shows an 8-character code, valid for five minutes and one use, that a device exchanges for its own revocable token; only the token's hash is stored (#260).
- **The Pomodoro focus timer is in the app.** It was in developer builds only (#261).
- **A red bookmark in the PDF view.** One per document, placed from the toolbar; the document opens on it, and a chip beside it jumps back from wherever citations or search took you.
- **YouTube transcripts get names and technical terms right (#298).** The uploader's own captions are used when a video has them. Otherwise speech recognition is primed with terms from the video's title and description and from a personal vocabulary in Settings, and the local model repairs a misheard term only when it prefers the corrected sentence in both orders. On a 37-minute talk, 9 of 10 misheard terms were repaired and none were introduced. A term still wrong can be fixed from the reader: the fix applies everywhere in the transcript, including search, and is remembered.

### Changed
- **A document is chunked by its measured shape, not by the type it was uploaded as (#223).** A manual uploaded as a book, or a meeting saved as notes, is now cut and expanded like what it is. A book whose code examples print timestamps is no longer read as a journal, and a tutorial divided into Parts of titled topics is a reference. Documents ingested before 0.16.0 keep the shape they were stored with.
- **Ask lets the model route a question its opening words only guess at.** "Which…" or "how does…" claimed a route the model never checked, and "How does X compare with Y?" went to the graph. On 160 held-out questions, routing went from 74% to 88% right; the model is consulted on more questions, about 110 ms each on a fast machine (#268).
- **Settings sets up a cloud provider in order: provider, key, model.** A key is checked with the provider before it is saved, and every provider lists its current models (Gemini 3.x, GPT-6, Claude 5.x) before a key exists.
- **The PDF view scrolls continuously.** Pages stack in one scroll, so the wheel, the paging keys and a text selection all run across page breaks; only the pages near the view are drawn.
- **Selected text offers Define for a term and Simplify for a passage**, both answered from the document's own passages rather than the selection alone.

### Removed
- **The "Where to start" panel and `/study/start` and `/study/path`.** Nothing ever filled them: the prerequisite extractor behind them was never run, and run, the local model found no prerequisites or invented them. Prerequisite edges stated in the text ("X requires Y") still show on the Map.

### Fixed
- **PDF text carried page headers, page numbers and line-break hyphens mid-sentence** ("two families of 69 storage engines", "bookques- tions"), which broke quote checks, search and the reader. They are removed at import (#296).
- **Direct mode invented the content of a pasted link.** It cannot open links, so a question like "blog for this video: <url>" got a made-up article. It now says so and points at Add Content, without calling a model; the receipt for that reply names no model (#297).
- **Hybrid and Cloud modes showed a warning that the machine had overruled the local chat model, and its "Switch" button failed with 404.** Using the cloud model was the mode working as chosen; the warning now reports only a local model the machine overruled.
- **In Hybrid and Cloud, Settings presented the local model as the chat model**, and the Dev Tools page showed a blank model and Ollama offline. Settings now opens with which model does what, job by job, labels the pickers as local, and says what the local model is in use for.
- **Picking a mode in Settings left "Which model does what" showing the saved one**, so Cloud picked but not saved still listed summaries on the local model. The table now previews the unsaved choice, marked Not saved, resolved by the same router (`GET /settings/llm/routing?mode=&provider=&model=`); nothing is saved until Save.
- **Cloud mode still read figures with the local model**, so a Cloud install kept qwen loaded for figures alone. Cloud now sends figures to the cloud model too, with the local reader as the offline fallback; no local model runs in Cloud while the provider is reachable.
- **A conversation started in Local mode kept answering locally after switching to Hybrid.** Ask copied the current default into the conversation as a pinned model; it now stays on Auto unless a model is picked.
- **Choosing Google Gemini in Settings kept `gpt-4o-mini` as the model and asked for a key before showing where to enter one.** New Gemini setups also defaulted to `gemini-1.5-flash-8b-001`, which Google has retired.
- **Suggested questions asked about things the document does not say (#66).** Each question must now copy the words that answer it from a passage of the document, and one document's suggestions are no longer padded with generic templates. Over two 200-question runs, answers flagged as not in the text fell from 13% to 9-11% of model questions.
- **A document parsed as a conversation lost all its text before the first speaker line.** An essay whose worked examples read as "Name: ..." lines kept 35k of its 79k characters, without warning. That text is now kept, as it already was before a first heading.
- **Generating cards for a document that no longer exists ran the model, then failed with a 500.** It is now refused with a 404 before any generation.
- **Two first writers to a fresh library's vector store could lose a note's embedding or fail an ingest.** Both found a table missing, both created it, and the loser failed. A table is now created once, under a lock.
- **A fresh library reported the first chat-model install as failed** (`UNIQUE constraint failed: settings.key`) although the model installed. Two writers of a setting no library had yet both inserted it; settings writes are now one upsert.
- **Closing a streamed answer early could strand a database connection**, logged as "Exception terminating connection" and held until garbage collection (with SQLite's write lock, if it was writing). A stream now stops at its next step instead of mid-query.
- **The backend logged a warning for every library document without a cover.** A missing cover is now an empty response, not a 404.
- **A document deck generated as "Hard" was labelled hard and was not.** Document cards ask about one sentence the text states, so they are stored as recall, and the generate panel no longer offers a difficulty it cannot honour.
- **A PDF reopened on a page you never read.** Every page shown was saved as the last read, citation and search jumps included; now only pages you scroll or turn to yourself are.
- **Chapter cards on technical books asked who did something and why, as if the book were a story.** Chapter cards now ask what each kind of book is for, and a technical or research card about a person rather than its subject is refused. A story read as technical from its preface is now classed by how its body reads.
- **Selecting text in the PDF painted a bar in the page margin.**
- **Dragging a selection across a gap in PDF text jumped it to the end of the page.** The text layer now carries the end-of-content guard pdf.js's own viewer uses.
- **A highlight made near a page break was saved to the page in view** rather than the page it was made on.
- **Deleting a document while its cards were generating could leave cards behind for a document that no longer exists.** Deleting now stops the generation, and the database refuses such a card; the upgrade removes any already left behind.
- **A model server Luminary did not start could grow to 13.7 GB during one ingest.** Ollama.app loses its 512 MB prompt-cache cap at reboot. Luminary now unloads the models when that cache balloons, and a banner says how to cap it for the way Ollama was launched (#289, #291).
- **Key points described only the opening of a long book.** They were written when the first three sections were summarized and never rebuilt; they now are once every section is, and summaries a restart interrupted resume (#263).
- **An unmarked book's first chapter was its title pages and contributor list**, so its practice questions asked about contributors. Chapters now start after the opening front matter (#271).
- **The Map told you to ingest a document when the entity model was missing.** It now says why the graph is empty and offers the install (#266).
- **In the live note editor, text below a diagram, table or code block could not be selected, and ArrowUp skipped lines** (#270).
- **Scraped DocBook pages kept their Prev / Next navigation lines** in sections and passages (#240).
- **Speech to text failed to install from a source checkout** with `No module named pip` (#262).

### Not fixed in this release
- **About one model-written suggested question in ten still gets an answer flagged as not in the text (#66).**
- **Generated cards are still below the factuality and clarity floors (#160)**, and chapter cards on a technical book can still quiz its preface (#252).
- **YouTube ingest is verified only in a macOS source run (#162)**, not yet in the desktop app or on Windows and Linux.

### Upgrading
- **This release migrates the database**: a table of paired devices, cards that are deleted with their document (cards already left behind are removed), the PDF bookmark, and a document's transcript vocabulary and corrections. An older version cannot open the library afterwards.

## [0.15.5] - 2026-10-07

### Fixed
- **On Windows, the first setting in `backend\.env` was silently ignored.** `install.ps1` wrote the file with a byte-order mark that the backend read as part of the key; the backend now accepts the mark and the installer no longer writes it.
- **`make luminary` printed "Luminary is ready" when the backend never started**, e.g. right after `make install` in a shell without `~/.local/bin` on PATH. Make targets now find uv there, and the launcher exits with the backend's error instead.
- **Highlights could not be removed in the desktop app.** Its webview answers every confirm() with no, so removal is now confirmed in the highlights panel; a test keeps native dialogs out of the app.
- **The reader's crash screen could only reload the whole app.** It now offers Try again, resets when another document is opened, and shows the component stack for a bug report.

### Added
- **`make install-dev`** sets up the contributor workspace (`backend/.venv` with the dev groups); **`make uninstall`** removes what an install added and keeps the library. Global tools and models it has no record of installing are listed with the command to remove them, never removed.
- **`scripts\uninstall.ps1`** does the same on Windows. `install.ps1` now records what it adds, including the four Ollama user variables and their earlier values, which uninstall restores.

## [0.15.4] - 2026-10-07

### Fixed
- **The desktop app could take 20 GB and get other apps force-quit.** Its model server kept up to 8 GB of prompt cache that the default model never reuses; it is now capped at 512 MB. The one-command Mac install had the same gap and is capped too.
- **A new book's first chapter questions waited behind other books' background chapters.** Background chapter writing now pauses until they are written.
- **The entity model was released the moment it finished loading**, so the next document paid a reload.
- **A question naming O'Reilly was dropped as naming someone the book never mentions**, because the book printed a curly apostrophe.

### Changed
- **Background work is quieter.** Figures, summaries and chapter questions nobody is waiting on now rest between model calls, so the fans stay down; they finish about twice as late. A new book's first chapters still run at full speed.
- **Settings > Background work** turns the pacing, and the writing of later chapters' questions, on or off.

## [0.15.3] - 2026-10-06

### Added
- **Practice by chapter (#231).** Each chapter gets its own questions: the first two at ingestion, the rest in the background while you read, nearest your place first, only when the machine can spare the model. They stay out of your reviews until you practise them.
- **The reader offers a chapter's practice at its end**, in the Read and PDF views: Practice, Later, or Don't ask for this book.
- **Choose how many questions to practise.** A run draws that many at random, unpractised first; only those join your reviews, and the rest wait for the next run.
- **Chapters are listed on the Study page and in the reader's Practice tab** with their new and due counts, so a chapter can be practised again at any time. Random chapter favours ones not yet practised.

### Changed
- **A new document finishes processing a few minutes later**: its first chapters' questions are written before its figures are analysed.

## [0.15.2] - 2026-10-04

### Fixed
- **Dictation failed with "Could not transcribe audio" after a fresh install of Speech to text.** The install took the newest PyAV, whose `open()` faster-whisper cannot call. It now installs the versions CI tests, an install with other versions is offered again, and a transcription failure names its cause.
- **Dictate showed "Invalid constraint" on a Mac with no microphone.** Each microphone failure now says whether no device was found, access was denied or the device is busy, and where to fix it.
- **Scraped DocBook pages headed chapters "Chapter 1. Philosophy — Prev Part I. Context".** The page's navigation line is no longer taken as a subtitle (#229). Applies to new ingests and re-parses.
- **Deleting a document left its notes collection behind.** An empty one is now deleted with the document; one holding notes is kept as an ordinary collection (#241).

## [0.15.1] - 2026-10-03

### Fixed
- **When the engine stopped after startup, the app went silent.** Every action said "Is Luminary still running?". The app now returns to the start screen with the reason and a Try again button.
- **A refused write showed a raw `mkdir … operation not permitted`.** The app now checks the folder and gives the steps that apply: another owner, a lock, no write permission, or a macOS refusal. Problem reports include the folder check and free space.
- **On a large Mac the app downloaded the 14B chat model without asking.** Every model that fits is offered with its download size and trade-off; one is marked recommended, and only the one you pick is downloaded.
- **A downloaded model was not used until you selected it by hand.** Ask on Auto kept asking for the absent default after you pulled another model. An installed model now becomes the chat model when the current one is missing, and every screen updates at once.
- **Every model failure said "LLM unreachable … run: ollama serve".** Ask, Practice, teach-back and summaries now name the cause (model not installed, still loading, the model's own error, server down, API key) and what to do; a missing model offers the model choice in place.
- **"Audio and video support" offered an Install button that could only fail.** It now says how to add ffmpeg (`brew install ffmpeg` on macOS) and offers Check again.
- **The app icon had no tile behind it on Windows and Linux.** All three platforms now show the same squircle tile.

### Known issues
- **On a fresh macOS 27 install, the first model download was refused once** ("operation not permitted") and the engine crashed at the same moment; the folder's permissions were fine and the cause is not known. A retry after reopening worked. The app now explains the refusal, offers the steps and restarts the engine.

## [0.15.0] - 2026-10-03

### Changed
- **The knowledge graph moved from Kuzu into SQLite.** Each graph row is deleted with the document, note or concept it describes, so deleted documents no longer feed the Map or Ask (#204, #205, #65). An existing library is copied on first launch in about a second; `graph.kuzu` is only read, never changed. On the dev library the store went from 225 MB to 25 MB.
- **`/search` no longer expands through the graph.** It changed no retrieval score on five datasets.
- **Settings and the first-run question recommend Hybrid for Ask and Practice.** The local model stays the default; Hybrid sends only the question and its retrieved passages to your provider.

### Fixed
- **Ask said "not found" when the document contradicted the question's premise.** It now states the correction and cites the passage (#158, open). Novels still fail, and the rate is unstable: 4 of 7 on four runs when it merged, 2 and 3 of 7 on 2026-10-02, the same on the build before this release.
- **The chat graph lookup never matched a name** because entity names are stored lowercased. It now ignores case.
- **Deleting a document left its summaries running** against the LLM. Delete now cancels them (#186).
- **Wikipedia articles kept "[ edit ]" under every heading** in chunks and citations (#159).
- **Text before a document's first heading was dropped**: a web article's lede, an arXiv paper's title page and abstract (#97). Applies to new ingests.
- **Audio ingested before 0.7.5 showed "No content available" in the reader.** Its transcript is backfilled as sections on upgrade (#97).
- **Ingest and reindex sampled different chunks for entities** (#63). The health panel now says how many chunks the entity count came from.
- **A failed entity extraction erased a note's entity links** (#65).
- **Practice cards asked which example the book used, or named the wrong person** (#230). Sentences that open with an example are no longer carded, and a card is dropped if it names someone the passage never mentions or if its answer barely uses its sentence. Blind-graded good cards rose from 0.65 to 0.70 over two runs.
- **A model split between the graphics card and the processor slowed answers with no explanation** (#156). A banner now names the share on the card and the work it slows.
- **A model download behind a Windows proxy setup script failed as a vague stall** (#155). The error now names the manual proxy setting that both the app and Ollama read.

### Added
- **The note search eval scores queries that share no word with their note** (`make eval-notes-paraphrase`, #100). Recall@1 0.64 and @5 0.79 on the 14 of 63 notes a local model could rephrase without overlap; long notes are not covered.

### Not fixed in this release
- **A suggested question can get an answer that cites nothing (#66).** The candidate fix also left real answers uncited, so it moved to 0.16.0.

### Upgrading
- **This release migrates the database.** The graph tables are added and filled from `graph.kuzu` on first launch; an older version cannot open the library afterwards.

## [0.14.5] - 2026-09-30

### Fixed
- **Spoken teach-back answers came back garbled.** Dictation now tells Whisper the app's language and decodes with beam search, instead of guessing the language of a few seconds of speech (it once picked Latin).
- **Teach-back grades changed between submissions of the same answer.** Grading is now deterministic, and the passage quote is asked for after the scores. On 35 test cards every answer now gets a score (was 113 of 140).
- **An empty run appeared in history beside the real one.** Leaving a run without answering anything no longer keeps it.
- **The same question came up twice in a run.** A correction card that restates the card it corrects is dropped.
- **Clarity showed a blank after every evaluation.** It is no longer shown for teach-back.
- **Note links and autocomplete** find notes by title as well as content, skip archived notes, and navigate instantly.

## [0.14.4] - 2026-09-30

### Added
- **Unit-first flashcards, on by default (`FLASHCARD_UNIT_SELECTION`).** Code picks the sentences worth a card and the model only phrases the question, so every card quotes the sentence that answers it. On 19 library documents, graded blind over two runs, good cards rose from 0.69 and 0.73 to 0.84 and 0.88, beating the previous prompt in every document type. Document cards now ignore the Easy/Medium/Hard choice and carry no Bloom level.

### Fixed
- **Flashcards were written from a paper's reference list.** A whole-document deck now skips bibliography chunks.
- **Some flashcards pointed at text the reader cannot see.** Questions naming "the text", "the sentence", "the speaker", a section label or a first-person narrator ("What did I exclaim") are now rejected.

## [0.14.3] - 2026-09-29

### Added
- **Favourites.** Star a document in the library or the reader, or a note, and find it again under a Favourites filter in Library and Notes.
- **The note editor has list and task editing.** Tab and Shift+Tab indent and dedent list items, task checkboxes can be ticked in place, and a shortcuts dialog shows the keys for macOS, Windows or Linux.

### Fixed
- **Generated flashcards often asked why something happened when the text never said why, or named no subject ("the narrator", "in this system").** The prompt now asks for a reason only where the text states one, and a question that leaves its subject unnamed is rejected. Hand-graded on the local model over two runs, good cards among those delivered rose from 0.49 to 0.71.

## [0.14.2] - 2026-09-29

### Fixed
- **After switching books, the reader could open on the previous book's note.** A note opened by link stayed pending when you returned to the library, and the next book picked it up. It is now tied to the document it was opened for.

## [0.14.1] - 2026-09-29

### Fixed
- **Pasting a screenshot into a note did nothing in the macOS app.** The app's web view withholds a pasted image from the page, so the desktop shell now reads it from the clipboard itself.
- **Two tests failed about one run in three.** Every database session in a test shared one connection, so a note's background work could roll back what the test had just saved. Each test now gets its own database file, copied from one built at startup, which keeps the Windows CI job within its time limit.

## [0.14.0] - 2026-09-28

Gates you can believe: `make ci` now runs every test it used to hide, and fails on new debt.

### Added
- **A web article that needs a sign-in can be imported from the page saved in your browser.** Attach it on the Web URL tab; the import keeps the page's order and images.

### Fixed
- **Imported web articles with link-preview cards came out jumbled**: card text glued into one link, card thumbnails repeated between the article's pictures. Cards now import as a linked title, their description and one thumbnail, in page order.
- **A members-only article imported as its public preview without saying so.** The import now warns that only part of the article arrived.
- **The first document imported after launch could freeze the app for up to 43s, and a note saved meanwhile failed with "database is locked".** Chunking loaded a text-splitting library, and with it the ML runtime, while holding the database's write lock. It now loads first, off the main thread.
- **Dictation could transcribe gibberish, then fail every later try with "network error".** A second click while the browser asked for the microphone started a recorder that never stopped, and its audio leaked into later recordings. Each recording now keeps its own audio, and an unreadable one answers with a message instead of a crash the browser reports as a network failure.

### Changed
- **Nothing is quarantined any more.** The 27 tests excluded as `unstable` and the 5 skipped only on GitHub run in CI again; 11 of them had been failing for reasons nobody saw, including ingestion tests whose entity-extraction double always raised, so extraction was never tested.
- **`make ci` fails on new code-quality debt and measures coverage.** Functions over 120 lines or complexity 20, SQL outside `repos/`, unused frontend code and a quarantine marker cannot grow; backend and frontend coverage have floors.
- **Chat's streaming answer moved to `runtime/qa_stream.py` and was split into steps**, which empties the layer linter's list of known violations. Answers stream exactly as before.
- **Smoke scripts that never called the server are now pytest tests**, so they run on every push instead of only against a live backend.

## [0.13.9] - 2026-09-27

### Fixed
- **On Linux the AppImage opened a blank window on current distributions** (Fedora 44, Bluefin). It bundled an old libwayland that the system's graphics drivers could not load against; graphics libraries now always come from the system, and CI checks the AppImage against the newest Fedora, Arch, Ubuntu and Debian drivers and opens it under Wayland.

### Changed
- **The README install starts with a download button per system, macOS first**; the Windows and Linux one-command installs follow as the alternative. `scripts/version.sh` moves the buttons' links to each new version.

## [0.13.8] - 2026-09-26

### Fixed
- **With no internet connection the library showed no documents, and questions, cards and notes never answered.** The page paused every request to the local backend while the computer was offline; it no longer waits on the network.

### Changed
- **The README leads with the one-command installs** and plays the full demo; source, Docker, model and configuration reference moved to `docs/install.md`.

## [0.13.7] - 2026-09-26

### Fixed
- **On a computer that cannot run local models, the home screen said "Answers are being written on this machine"** under the banner saying they are not. It now says answers need an API key there.

## [0.13.6] - 2026-09-26

### Fixed
- **The "can't run local models" banner did not appear in the session that found the graphics card unused.** The page trusted the previous launch's result and stopped asking; it now asks again while the chat model is loading.

## [0.13.5] - 2026-09-26

### Fixed
- **A computer whose graphics card the model engine cannot use was treated as able to run local models.** A driver on disk passed the check while the model ran on the processor, taking minutes per answer with no explanation. Luminary now checks where the engine put the model on its first load; if none of it is on the card, the computer is treated like one with no card, the model is unloaded and Hybrid or Cloud mode is offered (I-60).
- **Installing the chat model now loads it straight away**, instead of at the first question or the next launch.

## [0.13.4] - 2026-09-25

### Changed
- **Setup downloads one model, the embedder (133 MB).** The entity model (1.1 GB) and the answer-ranking model are installed by choice, from the setup screen, Settings or a "Suggested for this computer" card. Luminary marks what it recommends for the computer; ingest and search work without either.
- **A computer that cannot run local models is no longer offered them.** The chat and figure models read "Not on this computer", with the reason, instead of a failure, a problem report and a 3.2 GB install button.
- **The setup screen has one "Report this problem"**, covering every step that failed. One link per step produced several copies of the same report.
- **Blog and Thoughts publishing is a full-mode feature again.** It shipped in the desktop app, which runs in public mode; a public build now carries none of its code.
- **The dictation mic shows before speech to text is installed.** It was hidden, so nobody learned dictation existed; clicking it now offers the one-time download instead of recording.

### Fixed
- **Downloads and adding a web page failed on company networks that inspect secure traffic** with `CERTIFICATE_VERIFY_FAILED: self-signed certificate in certificate chain`. Luminary now trusts the certificates the operating system trusts, as a browser does (I-59).
- **A network failure is named for what it is**: an untrusted certificate, a proxy, no internet, or a connection cut off by a firewall. A certificate refusal on a model download read "Could not reach the local model server".
- **A computer set up to use a proxy was told it had no internet.** The connection check went around the proxy.
- **Large model downloads failed behind proxies that scan files before passing them on.** The 1.1 GB entity model timed out after 10 seconds with no data; the wait is now 5 minutes.
- **A proxy set in Windows' settings would have received Luminary's calls to its own local engine.** Local addresses now always bypass the proxy.
- **"Report this problem" never opened a text editor in the desktop app.** It was keyed on the server mode, and the desktop app runs in the same mode as a hosted server, so the report was shown in the page instead.

## [0.13.3] - 2026-09-25

### Added
- **The one-command installers remove Luminary too.** `LUMINARY_UNINSTALL=1` lists what it will remove and what it keeps, and asks first (`LUMINARY_ASSUME_YES=1` for scripts). It deletes only files Luminary wrote. Your library, your models and anything it does not recognise are left in place, listed with the command to delete them.
- **Every install ends by saying where the app went, where your library lives and how to remove the app.**
- **"Report this problem" on a failed download or setup step.** It opens a redacted report as a text file in the default text editor, saying where to send it. The user reads and edits exactly what they send, by any means; Luminary sends nothing. Names of people, computers, company networks, folders, web servers and documents are removed, along with timezones, keys and email addresses.

### Changed
- **The Windows uninstaller asks twice before deleting your library.** Tauri's "Delete the application data" box deleted the whole library with no second prompt. It is now labelled "Also delete my library", and ticking it brings up a confirmation that defaults to No. When the library is kept, the uninstaller says where it is.
- **Your own Ollama is left as it is, and its models can be reused.** The installer says when it finds one, warns if it is running, and offers to reuse matching models so they are not downloaded again. Every file is checked against its digest.
- **A failed install saves a report and offers to email it.** User and computer names are removed; your mail app opens with it filled in, and nothing is sent until you press Send.

### Fixed
- **A model download stuck at 0 MB never ended.** Ollama kept repeating the same byte count, so no timeout fired. A download with no new bytes for 60 seconds now fails, says what to check, and offers Try again, which resumes it.
- **Links that open a new window in the desktop app now go to the default browser or mail app.** With no handler, macOS's webview drops them and Windows' opens a bare webview window.
- **The installers stop before what used to fail halfway**: too little disk, a missing release or GitHub rate limit, Luminary still running, sudo, musl, PowerShell constrained mode, an older version over a newer one. Downloads retry, and a quarantined or truncated download is named as such.

## [0.13.2] - 2026-09-24

### Added
- **One-command installs on Windows and Linux.** `get-luminary.ps1` (`irm | iex`, per-user, no admin) and `get-luminary.sh` (`curl | bash`: the `.deb` on Debian/Ubuntu, else the AppImage) install the latest or a pinned release and refuse an asset without a matching `.sha256`.
- **A `v*` tag publishes the Windows setup, `.deb` and AppImage** with their checksums, only after each installed, opened and ingested in CI.

### Changed
- **`qwen3.5:4b` is the default text model off Apple Silicon**, whatever the RAM or card; a larger model is the user's pick in Settings. RAM alone chose 14B on a 64 GB machine with no card, and answers took 2-4 minutes.
- **An unsupported host is told before the download**, with the app's own message; it can still install for reading, search and notes.

### Fixed
- **A SIGTERM left the backend and engine running** on Linux and macOS, and an AppImage run without FUSE left them running when killed. Both now drain the process tree.
- **`LUMINARY_HOST_SUPPORTED` could not be set on a desktop install**; it is now read from the library's `.env`, and an empty value no longer stops the backend.
- **Hybrid mode with no API key failed card generation with a bare HTTP 500**; it is now a 503 that says to add the key in Settings.
- **Background work could delay a live answer**: figure analysis counted as a waiting user, and overdue background calls were admitted into a question's own call (one delayed the next question by 28 s on a 4-vCPU host).
- **Every ingest contacted the sites its suggested references linked to**, about 25 outside hosts per three documents, with web search off; 0.13.0 said a running app contacts no third party. Links are now checked only with web search enabled.
- **A host that refuses local models was offered the chat-model download.**
- **Chat suggestions showed fewer than four pills** when generation yielded fewer.
- **The AppImage menu entry had no icon**, and an AppImage that would not extract ended the install silently.

## [0.13.1] - 2026-09-23

### Fixed
- **With a PDF open, the nav rail and "Open full note" did nothing.** The PDF viewer re-ran its search effects on every render, an update loop that starved route changes; `goToPage` is now stable.
- **The PDF page flickered at some pane widths when macOS shows scroll bars always.** Fitting the page toggled its own scrollbar, which refit it again; the fit now measures the border box, with a stable gutter.
- **Dragging a reader divider stuttered.** The width is applied once per frame and committed on release, instead of re-rendering the reader on every pointer move.
- **The docked chat header was cut off beside a document**; its controls now wrap.
- **The enrichment status covered the PDF pager.** It is now an icon with a task count in the nav rail.
- **The test suite could write API keys into the developer's login keychain**, which made the desktop app ask for keychain access again. Every test now gets an in-memory keyring.

## [0.13.0] - 2026-09-22

### Added
- **Windows and Linux installers.** `desktop-installers.yml` builds a per-user NSIS `-setup.exe` (no admin prompt, unsigned), a `.deb` and an AppImage; each is installed in CI and must ingest and find a document before the job passes.
- **NVIDIA acceleration is a verified download, not a payload.** Installers ship CPU and Vulkan runners; CUDA (629 MB, what put the Windows stage over the NSIS ceiling) is offered from `/setup/components` only on a host with an NVIDIA device, resumed and sha256-checked before unpacking.
- **Direct mode in Ask** sends a question to the model without retrieving from the library (#79).
- **First run offers Local, Hybrid and Cloud**, where it offered no Cloud before. On a host that cannot run a local model, work the chosen mode refuses is skipped and named instead of failing, and changing the mode resumes it.
- **Blog note-refine step and sized images** when publishing.

### Changed
- **The engine runs from the library directory**, because Ollama resolves runners beside its own executable and an installed tree is read-only on Linux. macOS keeps running from the bundle.
- **A running app never downloads model weights or contacts a third party**; models are cache-only at runtime.
- **`make smoke` runs against the dev backend or the bundled app** (`LUMINARY_BASE_URL`), a skipped script now reports as a skip instead of a pass, and a script with no verdict after 30 minutes is killed and failed.

### Fixed
- **A 16 GiB Linux host was refused as under the 16 GB floor** (#139). Reported RAM is rounded up.
- **Deleted documents kept their summaries and stayed in the library summary** (#140).
- **A notes question with no subject answered `not_found`** with the matching note in context (#141).
- **Questions and new documents waited minutes behind background enrichment.** Background LLM calls are now capped at the serving width and admitted in arrival order, and calls a user or a new document is waiting on go first (#142).
- **`make smoke` rewrote the committed golden manifest** (#143); it is now a local cache.
- **The answer receipt named the cloud model when the local model had answered.** A routed cloud call that fell back to the local model because the provider was unreachable was reported as `engine: cloud`; the receipt and the stored history now name the model that served the answer.
- **The reader could not reach past the 200th section of a long document.** Citations, search hits and contents entries there opened the book at its first page, and scrolling stopped on a spinner.
- **Audio added without a content type was stored with no transcript** and reported complete.
- **A Wikipedia link could not be added**: a pre-check the site refused aborted the ingest before the article extractor ran.
- **A YouTube link that could not be read said only "exit 1"**; it now carries YouTube's reason.
- **A failed eval search scored as a miss** instead of failing the run.
- **Notes editor**: caret jumps and dead mouse selection near rendered blocks, runaway drag-selection redraws, and scroll position lost when toggling split preview.

## [0.12.11] - 2026-09-18

### Fixed
- **Citation clicks could land on the wrong page.** The PDF viewer searched with a page prop fixed at mount, so any citation clicked after the first fell back to a full-document scan and stopped at the first coincidental match (a table-of-contents heading) instead of the cited page.
- **A blank line in EPUB alt text dropped the image entirely.** 113 of 161 figures in a real O'Reilly EPUB were affected; whitespace is now collapsed before the alt text reaches the markdown image syntax.
- **HTML comments used as hydration boundaries corrupted markdown.** A `<!--$-->` marker was read as literal content and wrapped adjacent links in bogus inline-math delimiters; comments are now stripped before serialization.
- **"Open full note" did nothing on an unedited existing note.** The composer treated "nothing to save" as "no note exists" and silently closed instead of navigating.

## [0.12.10] - 2026-09-18

### Added
- **O'Reilly Learning books ingest from their URL for subscribers.** Paste a book or chapter link; the session cookie is stored owner-only in `DATA_DIR`, and a book missing any chapter fails rather than ingesting as complete.
- **EPUB figures render in the reader**, served by `GET /documents/{id}/asset/{path}` (images only), and EPUB covers come from the archive's declared cover.
- **Key Points and Detailed summaries are assembled from section summaries** without an LLM call; Regenerate still asks the LLM. The detailed summary keeps every authored section whole and omits only publisher boilerplate.

### Fixed
- **An EPUB chapter the book's TOC lists once is served as one chapter** instead of one per sub-heading; files the TOC points into several times (Gutenberg) still split.

## [0.12.8] - 2026-09-14

### Added
- **Visual cover and thumbnail tiles in Library cards.** Replaced the small 2-line text notes in `DocumentCard` with rich visual media tiles:
  - **YouTube videos**: Instant, zero-cost video thumbnails derived directly from the video URL.
  - **PDF & EPUB books**: Rendered Page 0 cover images rasterized on-demand via PyMuPDF at 120 DPI, converted to lightweight WebP, and cached in `DATA_DIR/covers/` for subsequent instant streaming via `GET /documents/{id}/cover`.
  - **Articles & Papers**: Automatic fallback to the earliest extracted non-decorative diagram or figure from `ImageModel`.
  - **Procedural resonance banners**: Deterministic generative glassmorphism banners seeded by document type, domain facets, and the one-sentence summary for text-only documents.
- **Universal study session revisit and history review.**
  - Review completed practice sessions from the document Practice tab and global Session History, including per-card predictions, actual recall results, answers, and source excerpts.
  - Added review mode in `RecallRunner` allowing seamless navigation across previously completed cards without altering FSRS scheduling.

### Fixed
- **Flashcard generation starvation on dense and single-section documents.**
  - Extended chunk classification to supplement sparse concept chunks with content passages across the document, preventing starved prompt contexts and repetitive questions.
  - Implemented resilient fallback to advance to next unused passages when initial passes yield zero cards.
  - Scoped lexical duplicate excerpt checks to question content-token overlap, ensuring distinct concepts cited from the same passage are properly retained.
  - Synchronized model diversity instructions across prompt specifications and snapshots.
- **In-document search stepping and single-click citation navigation.**
  - Implemented hybrid occurrence-stepping in-doc search with active match highlighting and section counters.
  - Fixed citation navigation race conditions to ensure single-click citation navigation reliably scrolls, highlights, and centers passages while cleanly coordinating with in-doc search.

## [0.12.5] - 2026-09-13

### Fixed
- **Knowledge Graph "Find in document" reliably navigates and centers on matching passages.**
  Resolved missing document scoping on knowledge graph entity and diagram nodes,
  allowing direct routing to `/library?doc=<id>&search=<term>`. Fixed reader race conditions
  where previously saved reading positions overrode search targets, ensured lazy sections mount
  their bodies eagerly when targeted so search highlights render immediately, added layout-shift
  stabilization via `settleIntoView`, and added multi-token fallback search highlighting (PR #134).
- **Flashcard deduplication and generation counts scoped to document.**
  Scoped near-duplicate deduplication to the document boundary, preventing false dedup collisions
  across different books while backfilling near-duplicates properly within document scope (PR #134).
- **Voice input UI overlap and active listening indicators.**
  Resolved text overlap between speech-to-text live transcripts and prompt input fields across
  Chat, Notes, Feynman, and Teachback, and added smooth audio-wave pulsing animations (PR #134).

## [0.12.4] - 2026-09-12

### Fixed
- **Dynamic Edit no longer displays large whitespace voids above saved tables.**
  `rehypeRaw` foster-parented inter-element whitespace text nodes from markdown
  tables into a leading text node before the `<table>` element, which rendered
  as dozens of blank lines inside CodeMirror's `white-space: pre-wrap` container.
  A new `rehypeCleanTableWhitespace` plugin strips inter-element table whitespace
  before HTML parsing, and `.cm-md-block` now enforces `white-space: normal` with
  consecutive empty-line compression (PR #133).
- **Smooth block movement and media rendering in Note Editor.** Images and
  Excalidraw diagrams are now treated as atomic blocks and remain rendered when
  navigating past them with arrow keys, eliminating 600px viewport height jumps.
  Added Tab/Shift-Tab table navigation, Notion-style block hover action bar, and
  clean `\n\n` spacing normalization on block swaps (PR #133).
- **Chat-graph routing no longer misgrounds real answers.** Evaluated and resolved
  misgrounding regressions where graph-based routing could diverge on answerable
  prompts (PR #132).

## [0.12.0] - 2026-09-11

### Fixed
- **Citation highlighting no longer targets the chunk's first 150 characters
  instead of the sentence that answers the question.** `synthesize_node` built
  every citation's preview snippet as a plain head cut, so the reader's
  click-to-highlight landed on generic opening prose while the actual
  Recall/Precision content sat three sentences later in the same chunk. It now
  calls the sentence-scoring excerpt picker already used elsewhere in the
  codebase, so the snippet is still a verbatim slice of the retrieved chunk
  (I-33) -- just a smarter choice of which slice.
- **Progressive summarization no longer nearly doubles background LLM calls on
  large documents.** The feature seeded a bulk of section summaries in the
  background, but the fast-path document-summary check ran before any
  existed, fell through to chunk map-reduce, and then the section summaries
  ran anyway -- 20 calls where the pre-feature code made 12. It now seeds
  exactly the section count the fast-path check requires before generating the
  document summary, then fills in the rest; a regression test asserts zero
  map-reduce calls and the exact call counts on a 10-section document.
- **A denied Keychain prompt no longer reverts every cloud provider setting to
  its default.** `_keyring_get`/`_keyring_set` caught only `NoKeyringError`;
  `KeyringLocked` (a user clicking Deny) escaped into the broad exception
  handler around `load_llm_settings`, aborting the whole settings load instead
  of leaving just that one field empty. Both now catch `KeyringError`, so a
  denied field degrades alone and the app falls back to its existing
  plaintext-prefixed DB storage for that field.
- **Windows machines are no longer refused a local model they can run.** The
  accelerator probe tested `/dev/nvidiactl` and `/proc/driver/nvidia/version`,
  which do not exist on Windows, so every Windows host resolved to
  `no_accelerator` and `LLMService._resolve_model` raised on every local call --
  an RTX 4090 included. Windows now checks for the driver libraries Ollama
  itself loads, `nvcuda.dll` and `amdhip64.dll`, and falls back to `nvidia-smi`
  on PATH. Refusing an accelerator-less Linux box is unchanged and deliberate.
  No CI runner is Windows and `conftest` pins the verdict for the suite, so the
  guard is a platform-pinned test; removing the branch turns five of it red.

### Added
- **The desktop shell asks the backend to stop before signalling it.** Windows
  has no SIGTERM, and terminating the process skips `lifespan`'s shutdown --
  the enrichment worker, the ingestion jobs and every task registry drain there
  before the database closes, so skipping it cuts an ingest mid-write and leaves
  the stores disagreeing. `POST /setup/shutdown` takes a per-launch secret the
  shell hands its own backend; without one it refuses everyone, so a source
  install is unaffected. What accepts is not also signalled -- a second SIGTERM
  while uvicorn is unwinding abandons the drain.
- **The backend's parent watchdog would have killed the desktop shell on
  Windows.** `os.kill(parent_pid, 0)` is the Unix liveness idiom and, on
  Windows, CPython documents it as TerminateProcess with the exit code set to
  the signal -- so the five-second poll would terminate the shell it was asking
  about, with exit code 0, looking like a clean quit. Windows now asks via
  `OpenProcess`/`GetExitCodeProcess`, and the stop path uses
  `signal.raise_signal` rather than `os.kill` against itself. Latent, not live:
  only the desktop shell sets `LUMINARY_PARENT_PID` and it has no Windows build
  yet. Now I-54.
- **The supervisor kills a process tree on Windows, through a Job Object.** A
  GUI binary has no reachable process group there -- console control events
  need a shared console -- so each child gets a job with
  `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`. Python, Ollama and the model runners
  die when the last handle closes, which covers the crash and force-quit cases
  no shutdown hook reaches. `host/tests/tree.rs` spawns a grandchild and
  asserts it dies with the tree; it runs on both platforms and fails when the
  kill is narrowed to the leader.
- **`src-tauri/host`, a crate for the half of the shell that differs per
  platform.** `tauri-build` needs a resource compiler macOS does not have, so
  nothing in `luminary-desktop` can be compiled for Windows locally.
  `luminary-host` has no Tauri dependency and is checked for
  `x86_64-pc-windows-msvc` by `make desktop-test` on any machine.
- **`desktop-shell-windows`** runs `cargo test --workspace` on
  `windows-latest`, so the job object is executed rather than merely compiled.
- **`icons/icon.ico`**, without which `tauri-build` panics before compiling a
  line for a Windows target.
- **CI runs on Windows.** `windows-host-policy` installs the backend with
  `uv sync --frozen`, imports `app.main` and runs the host-support tests on
  `windows-latest`. It is deliberately narrow -- `make ci` and `make smoke` on
  Windows are a later gate -- but it covers the class of defect that shipped in
  0.11.2, where a policy about hosts had no runner on two of the three platforms
  it decides.

### Changed
- **The shell's log, environment and bug reports are no longer macOS-shaped.**
  The log had no directory at all on Windows (`%LOCALAPPDATA%\Luminary\Logs`
  now, `$XDG_STATE_HOME` on Linux); `base_env` cleared the environment and
  restored only `HOME`, but Windows CPython does not start without
  `SystemRoot`; and `report.rs` scrubbed only `HOME`, so a Windows report would
  have carried `C:\Users\<the user's name>` in every path.
- **A Linux install no longer downloads 3.9 GB of CUDA it never uses.** PyPI's
  torch is the CUDA build on Linux x86_64 -- 915.7 MB of torch, fifteen
  `nvidia-*-cu12` wheels at 3013.9 MB and triton at 188.4 MB -- while
  `embedder.py` and `retriever_strategies.py` both pass `device="cpu"` and no
  `cuda` or `mps` reference exists anywhere in `app/`. Linux and Windows now
  take `torch==2.10.0+cpu` from the PyTorch CPU index: 188.9 MB on Linux, from
  4118.0 MB. **This buys install size and nothing else** -- no inference gets
  slower, because none of it was on a GPU. Windows was already CPU-only
  (113.8 -> 113.7 MB) and gains nothing but the shared version. macOS is
  unchanged, still PyPI's 2.10.0.
- **`windows-host-policy` runs the full backend suite and lint scripts, not a
  narrow slice.** Doing so found three real bugs invisible to the previous
  job: `bash` resolving to a WSL stub instead of Git Bash, about a dozen
  `.read_text()` call sites defaulting to cp1252 instead of UTF-8, and a
  blog-publishing path built with `str(Path)` instead of `.as_posix()`. All
  three are fixed; a test asserting Unix-only executable-permission semantics
  is now skipped on Windows instead of failing there.

## [0.11.2] - 2026-09-10

### Added
- **Luminary checks whether your machine can run a local model, and says so.**
  An Intel Mac through Docker decodes at ~6 tok/s and takes ~121s to answer one
  question; the native installers already refused that host, and Docker was the
  remaining door. On an unsupported system the library still opens -- reading,
  search, notes and the learner record need no fast model -- and a banner names
  the API-key arm and the hosted version coming after 1.0.0. The check is for the
  accelerator, never for Docker: a container with a GPU passed through is a
  first-class host, and a bare-metal box without one is not.
- **Local model calls are refused on those hosts, not merely flagged.** The
  refusal sits where a call is issued and reads the model that will actually run,
  so a pinned local model is refused on the same terms; describing a route is
  never refused, because role resolution asks what an 8GB host *would* use. A
  cloud model is never refused -- a key makes the host irrelevant, and that is the
  way out the message names. `LUMINARY_HOST_SUPPORTED=1` overrides all of it.
- **`docker-compose.gpu.yml` and `make docker-run-gpu`** hand the model container
  an NVIDIA GPU, which is the only container setup Luminary supports. Kept as an
  overlay because a device reservation is not advisory: in the base file it would
  break every host without a GPU to help the one that has to opt in anyway.

## [0.11.1] - 2026-09-10

### Added
- **A library that already existed is offered the engine question.** The
  fast-or-private choice was mounted only by the first-run guide, which the Hub
  shows only for an empty library, so everyone who upgraded kept the local
  default without being asked and met a 14-37s answer with no explanation for
  it. The Hub now offers the same question once, and the key panel says where to
  get a key and where the key will be stored.

### Fixed
- **Picking a provider no longer routes to another provider's model.** Routing
  concatenates two settings written independently, so accepting the offer with
  Anthropic -- the question's own default -- sent `anthropic/gpt-4o-mini` and the
  first answer could not resolve. A provider change carries that provider's
  default model; a model chosen for the provider you keep survives (I-53).
- **The key panel no longer promises a keychain that is not there.** Docker and
  headless Linux have no OS keyring, and the write path already fell back to a
  plaintext row in the library database. It now reads which case the machine is
  in and says so before you paste anything.
- **Ask is back on the learner rail.** Off it, there was no way to ask across the
  whole library -- compare two books, search everything -- because a docked
  conversation is pinned to its document. `/chat` stayed routed, which in a
  desktop app with no address bar is not the same as reachable.
- **A banner above the route no longer pushes the bottom of the page off screen.**
  `main` was a block box, so a page sizing itself with `h-full` measured the whole
  viewport while starting below the focus pill: every full-height page lost its
  last 42px. In the reader that strip was the docked panel's footer -- the mic,
  Open full note and Done.
- **The docked teach-back answer offers the mic**, as the Study page's already did.
- **One malformed verdict no longer takes out a run's results.** A model that
  answered `"misconceptions": [["a", "b"]]` had the nesting written to the row, and
  every later read of that session 500'd -- so "Explain it" reported the backend
  unreachable while it was fine. Lists are flattened on the way in and on the way
  out; `test_teachback_result_shapes.py` holds it.
- **Emptying a deck removes the runs it empties, and keeps your progress.** A
  document holding three cards listed four practice runs built on cards that were
  already gone; none could be entered. Replacing a deck, deleting all of it,
  deleting a selection and deleting one card now each delete a run whose plan
  holds nothing that still exists, warn before they do, and never touch a review
  event -- the streak, active days and accuracy are the record of what you did,
  not of what the cards say (I-52). The two delete endpoints report the runs they
  removed, so the count in the toast is one the server sent.
- **The reader lists the runs on the document**, the same rows the Study page
  shows, so a run started in the reader can be entered or deleted from either
  surface. Both lists now carry recall runs too: the Study page filtered them out,
  and its Resume button silently started a new session instead of the one named.

## [0.11.0] - 2026-09-10

### Added
- **First run asks where answers should come from**, fast or private, each stated
  with its own measured latency. No key still means a fully working local app.
- **Every answer carries a receipt** — engine, latency, cost, and what left the
  machine — and source chips paint when retrieval returns rather than after the
  last token. `make measure-ttft` reads the figure the receipt reports, so a
  quoted number is the one a user sees.
- **The reader's work happens beside the document, not over it.** The note
  composer, the conversation, an explanation, the flashcard generator and the
  Feynman session were five dialogs; they are five faces of one docked panel.
  `readerSurfaces.test.ts` forbids a dialog primitive anywhere under
  `components/reader/`.
- **Practice is a recall loop.** The face opens on the deck for what is being
  read, the answer is not rendered until the learner has committed, and revealing
  puts the reading pane on the section the card came from.
- **A teach-back is scored, shown against its rubric, and can be answered again**
  — retried in place, because deleting a session would keep the FSRS move it
  appeared to undo.
- **A citation points in the terms its source has** — a moment for a recording, a
  page for a paginated document, otherwise the section — and lands on its passage
  marked, centred and held there.
- **Dictate instead of typing** — into a note, a teach-back answer or a
  question. Whisper runs on the machine and nothing is uploaded; the mic button
  appears once the Speech to text component is installed, which the bundle
  cannot ship because faster-whisper carries GPL code.

### Changed
- **The learner rail is five items** — Home, Library, Notes, Study, Progress. Ask
  leaves it as a `feature`: `/chat` stays routed and public, because the docked
  conversation is served by its routers. Blog moves to public, because what a note
  becomes when it is shared is the point of writing one.
- **One door per feature in the reader.** Note, Flashcard and Clip left the
  selection bar and Practice and Chat left the header — five second doors to faces
  the panel already carries. Highlighting is passage capture now; a highlight
  resolves to a section or page where a clip carried a chunk.
- **A citation clicked in the docked conversation is answered beside it.** It
  routed to `/library` unconditionally, which remounted the reader and took the
  conversation down with it.
- **Settings report where each unit of work actually runs**, rather than naming a
  mode.

### Fixed
- **An entity is never related to itself.** Co-occurrence paired an entity with
  its own repeated mentions and the weight grew fastest on the protagonist, so
  "How are the two mentions of Ulysses connected?" was the top-ranked graph card.
  8,235 of 74,376 edges were self-pairs.
- **A question may not point at the page it came from.** The deixis gate held 16
  literal phrasings; it is keyed on the referent now and refuses 2.8% of existing
  cards with no false positives.
- **Teach-back grades the question it asked.** The evaluator never saw it, and
  "the passage" was the whole generation batch's chunks.
- **A run counts only cards the deck still holds** — "7 of 8 reviewed" over a
  three-card deck.
- **Clustering no longer holds SQLite's write lock across an LLM call** (#88).
- **Quitting no longer waits five minutes** on background thread work.

## [0.9.0] - 2026-09-04

### Added
- **Documents carry three facets — form, domain and register — and the library
  shows them.** `content_type` was four questions in one enum, and the
  `is_technical` column existed because the enum could not carry technicality;
  seven consumers re-derived it and disagreed. The facets sit behind one derived
  `DocumentProfile`, `GET /documents` and `GET /documents/{id}` return them, and
  the library filters on them. A null facet stays null: recording an unmeasured
  document as `general` would show a decision that never happened.
- **The entity model is released after 180 seconds idle**, returning 1.4 GB.
  Only ingestion and the reindex script need it, so the reload is paid by a job
  that already takes minutes rather than by someone waiting for an answer.

### Changed
- **16 GB is the supported floor, and the one-model profile is retired.** It
  kept a single model resident, so every switch between the chat model and the
  reader was an eviction — 9.6 s to 155 s per reload on an Intel i7-8850H. A
  smaller machine now runs the same profile and is told it is under the floor
  rather than being silently narrowed.
- **Every path that sizes the machine reads the same band.** `install.sh`,
  `install.ps1`, `bootstrap.sh` and `supervisor.rs` size `OLLAMA_NUM_PARALLEL`
  from physical RAM rather than from the profile name, and residency from the
  profile. Keying width to the name is what let a 16 GB laptop silently take two
  serving slots when the `public` profile was retired.

- **`docs/roadmap.md` is a roadmap again.** It had drifted into a defect log
  against its own rule; the nine remaining defects moved to the issue tracker
  (#95-#103) with their evidence, and the file now carries four upcoming
  features — Anki import, sync through a file-sync service, a mobile client,
  and multi-language support. 297 lines to 167.

### Fixed
- **A 24 GB Mac running the bundled app gave Ollama one model slot while the
  backend resolved two models against it**, so the pair was chosen and then
  evicted on every switch. `supervisor.rs` sizes the drag-installed DMG, which
  has no install step, and it had kept the retired 24 GB band.
- **Model footprints were read from a process RSS, not from the runtime.** On
  unified memory the runner's RSS double-counts weights it maps, so the reader
  measured 8.77 GB against the 6.81 GB Ollama reports. Residency is now
  `/api/ps` only (I-39).
- **A parent section stored its children's text**, so a PDF's parent sections
  duplicated everything beneath them.
- **The page field could reach a printed page number**, and a page number set in
  display type was read as a section heading.
- **Notes could not generate their own flashcards**, and a run that produced
  zero cards did not say why.
- **Eval metrics recorded the unscoped arm and stopped inventing verdicts.**

- **`DEEP_DIVE.md` described a version of Luminary that no longer exists.** It
  named `mistral` as the default model and port 8000 as the backend, said the
  OS-keychain migration was "planned" and that a Tauri desktop wrapper was "not
  on the active roadmap" — all four shipped or changed. It also had the wrong
  FSRS version, an unsourced retention claim, a `Semaphore(10)` that is 3, two
  graph diagrams naming nodes that do not exist, no mention of Concepts (the
  studyable atom), 2 of 5 Kuzu node tables and 4 of 27 relationships, and no
  cross-encoder in the retrieval funnel. Rewritten against the code.
- **`docs/` carried a 1,780-line plan whose work had shipped.** Every problem
  `model-and-eval-plan.md` gated is closed — run provenance, repair counting,
  corpus routing, the summary judge reading 8,000 raw bytes, the uncapped
  `OLLAMA_MAX_LOADED_MODELS` on the DMG path, and interactive-vs-background
  scheduling. Deleted per the roadmap's own instruction, its capabilities moved
  to the Shipped table, and its footprint estimates were already superseded by
  the registry's measured values. `okf.md` cut from 97 lines to 34: it now
  describes the grounding assembler that exists, not the file projection that
  does not. DEEP_DIVE's philosophy section rewritten — the "25 golden
  principles" framing it cited exists nowhere else in the repo.
- **19 docs became 13.** `release-credentials.md` and `demo-assets.md` folded
  into `releasing.md`, `router-verification.md` into `patterns.md`, and
  `concept-model-design.md` + `okf.md` into `concepts.md` — one subject that had
  been split across three files. The two heavily-referenced study contracts were
  left alone: they are live contracts, not short unimportant files. Verifying
  afterwards caught two things the link checker cannot see — a find-and-replace
  that turned a true roadmap sentence false, and four `§N` citations in code
  pointing at sections that never existed.

## [0.8.28] - 2026-08-28

### Fixed
- **Re-uploading a document you already have looked like it did nothing.**
  Ingestion dedupes on file hash, but the endpoint answered `"processing"` for a
  copy that was already complete — so the client tracked a document that would
  never move and no progress ever appeared. It now answers `"duplicate"`, and
  the upload dialog says the document is already in your library.
- **A library card could say a document was finished while its enrichment was
  still running.** The badge reported one job — image_analyze, else
  image_extract, else the newest — not the document. Six job types exist, so a
  document whose image work had finished read "Analysis complete" while its
  concept_link was still queued, contradicting the enrichment pill on the same
  screen. It now aggregates over every job for the document.
- **The enrichment and ingestion overlays covered the nav rail.** Both sat at
  `left-5` while the rail is 72px wide and always rendered, so they hid the
  streak widget, the dev icons and the settings controls.
- **The README did not say what an Intel Mac should actually do.** Both documented
  Docker topologies run generation on a CPU with no GPU (~6 tok/s, ~121s a
  question), and neither the install section nor the platform table suggested
  the hosted-model option that fixes it. Says so now, with the privacy trade
  stated.
- **Figures were missing from the feature table** despite being extracted,
  described by a vision model and fed into answers — and being the one genuinely
  expensive part of ingest.
- **`eval-coverage.md` claimed `make smoke` runs ~230 scripts.** It runs 178.
  The note-search eval was also missing from the coverage table.
- **The README had no updating section.** Four install paths, no statement of how
  to update any of them, and the Docker one is easy to get wrong (`make
  docker-run` already passes `--build`). `make dev`, `make clean`, `make logs`,
  `make eval` and `make docker-build` were also missing from the command table.
- **A TODO pointed at a doc that does not exist** and at work already done: the
  OS-keychain migration shipped in `settings_service`. Replaced with what is
  actually load-bearing — the generic `PATCH /settings` bypasses the keyring, so
  secrets must go through `PATCH /settings/llm`.

## [0.8.24] - 2026-08-28

### Fixed
- **A 128-page book extracted 81 "figures", 79 of them pages of body text.**
  PDFs generated from reflowable sources carry one fill rectangle spanning the
  whole flow; the wash guard clipped it to the page before measuring, which is
  exactly the page's text column. Each cost a vision call to paraphrase text
  already indexed verbatim — 34 minutes to fail on this host. Now 2 images and
  143 seconds. Re-extraction also retires figures the extractor no longer
  produces, so an existing library is fixed by re-extracting rather than
  re-uploading. Do not restore the clip-then-measure order (I-38).
- **Vision calls timed out at 300s on a host where they take 278-305s.**
  The ceiling now follows the start-up host measurement, so only a host that
  measured itself slow waits longer; fast hosts are unchanged.
- **The Intel Mac path of `make ci` could not run the backend suite at all.**
  The CI image was built from `backend/` and so never contained
  `surface-manifest.json`; every test importing `app.main` died at collection.
  It builds from the repo root now and runs the suite.
- **A re-extraction that could not read every image deleted the ones it missed.**
  The extractors skip an object they cannot decode, rasterize or write, so one
  transient read failure retired a stored figure and the description that cost
  minutes of vision time. Retiring now requires a complete pass (I-38).
- **The Intel Mac CI image inherited the host's model cache.** `backend/.luminary`
  survived a context-root-anchored ignore rule, so `ruff` linted 418MB of
  vendored model sources and the gate went red before pytest ran.
- **`DEEP_DIVE.md` quoted eval thresholds and SLOs that were not real.** It
  listed HR@5 ≥ 0.60 / MRR ≥ 0.45 / faithfulness ≥ 0.65 against actual floors of
  0.50 / 0.35 / 0.30, called nDCG@10 a gate when it is report-only, described a
  70-row corpus that is now 27 files, and claimed performance SLOs are "enforced
  in CI" when every one of them is `@pytest.mark.slow` and excluded. Rewritten
  against the code, and the README's matching nDCG@10 claim corrected.

## [0.8.2] - 2026-08-28

### Added
- **The Blog & Thoughts panel lists what you have not published yet.** It showed
  posts already on your site, so the note you opened it to publish was the one
  thing it could not show.
- **`make docker-stop` and `make docker-down`.** There was no way to bring the
  compose stack down; `down` never passes `--volumes`, so the library survives.

### Fixed
- **`make stop` and `make clean` killed browsers instead of the app.** Both
  matched every socket on the port rather than the listener, so a tab left open
  on Luminary was SIGTERMed then SIGKILLed while the app kept running.
- **Stopping the container SIGKILLed it about half the time.** Shutdown is
  variable — 10.8s settled, over 30s if it lands while a model is loading — and
  Docker's 10s default cut it off, risking a stranded Kuzu lock. Every stop
  ceiling is now 90s; `-t` returns as soon as the process exits, so a normal stop
  is no slower.
- **A stale Docker build toolchain now fails in under a second instead of
  hanging or dying mid-build.** compose 2.0.0-beta.4 creates the container and
  never starts it, attached or detached; buildx below 0.17.0 is refused outright
  by a current compose. Both are checked up front, while stop and down keep
  working regardless.
- **The docker targets failed with `command not found` when Docker was merely
  not started.** Docker Desktop installs its CLI symlinks only on first
  successful run, so "not on PATH" was never evidence it was missing.
- **A deleted note could keep coming back from note search.** Keyword search
  joins the notes table so it could never serve one; semantic search read the
  vector index directly and had no such join, so a delete that failed silently
  left the note findable for good.
- **Public builds shipped code for features they cannot run.** Mode gating hid
  the buttons but still compiled the components in; a build check now keeps them
  out.

## [0.8.0] - 2026-08-27

### Added
- **Inference can run on the host instead of inside the Docker VM.**
  `make docker-run-host-ollama` leaves the Ollama container out, so the model
  stops competing with the embedder, reranker and entity model for the VM's
  capped CPU.
- **`scripts/diagnose-slow-host.sh` answers "why is answering slow here" in one
  command** — build, start-up probe, resolved context budget, and where a real
  question's seconds went. It starts nothing and changes nothing.

### Changed
- **A host that measured local inference expensive at start-up now answers with
  a narrower prompt**, and skips the LLM call that confirms the intent the
  heuristic already chose. Both follow the same start-up measurement, never a
  platform check; `QA_INTENT_LLM_FALLBACK_ON_SLOW_HOST=true` restores the call
  at the cost of ~17s per affected question.

### Fixed
- **"Summarise" never routed to a summary.** Only two of the verb's eight
  spellings matched, so every `-ise` form and every tense fell through to search.
- **A cached document summary was prepended to the prompt unbounded.** The
  context budget bounded the retrieved passages only, so a summary question
  against a long document pushed the prompt past it.
- **`OLLAMA_URL` was hardcoded in the compose file**, so exporting it to move
  inference onto the host was accepted by the shell and silently discarded.
- **The retrieval eval measured a funnel the app does not ship.** `/search`
  defaults `rerank=false` and the arm never asked, while the same run's
  answering path reranked. Retrieval baselines recorded before this are the
  unreranked funnel and do not compare to later ones.

## [0.7.9] - 2026-08-25

### Fixed
- **Section summaries could be lost when the app stopped.** They run behind the
  document becoming readable, but nothing cancelled that work at shutdown and
  nothing recorded it was owed — so closing a laptop mid-ingest left a document
  permanently without summaries. Shutdown now waits for them, and a bounded pass
  on the next start finishes any that were interrupted.
- **`VISION_MODEL` was never a real model id on older Docker Compose.** The
  default used nested interpolation, which older Compose passes through
  verbatim. It fell back safely, but the setting did nothing.
- **`frontend/package-lock.json` was not updated by a version bump**, so it sat
  on 0.7.5 until an unrelated build corrected it.

### Changed
- The README states the disk the Docker path needs (~10 GB) and how to reclaim
  it without deleting your library.

## [0.7.8] - 2026-08-25

### Fixed
- **0.7.7's compose file would not parse on Docker Compose older than ~2.20**,
  which rejected the whole file with
  `services.app.depends_on.ollama Additional property required is not allowed`.
  Reproduced against v2.17.3 and verified fixed there.

## [0.7.7] - 2026-08-24

### Fixed
- **The Docker stack would not start if you already had Ollama installed.** The
  daemon reported `bind: address already in use` and nothing explained it. The
  port was never needed -- the app reaches Ollama over the compose network.
- **A first run reported the chat model missing.** The app warmed up in parallel
  with the model pull, so it asked an empty Ollama for a model that was still
  downloading. It waits for the pull now.
- **The startup warm-up cancelled the model load it exists to avoid.** Its 60s
  timeout was shorter than a cold load on a CPU-only host, and giving up closed
  the connection, which makes Ollama abandon the load. Every later request then
  started from nothing.
- **A book took minutes longer to open than it needed to.** Section summaries
  ran inline for documents under 40 sections, and each one is an LLM call:
  `alice_in_wonderland` spent 330 of its 390-second ingest on 12 of them. They
  now run behind the document becoming readable whenever generation is local --
  `frankenstein`, a longer book, reaches complete in 85s.
- **Ollama was allowed an 8192 MB prompt cache on every machine**, more than a
  default Docker VM has in total, and models unloaded after 5 minutes because
  the backend could not set `keep_alive` where Ollama reads it.
- **Peak ingest memory scaled with document size** rather than with a batch.
- **A YouTube URL is no longer parsable as a yt-dlp option**, and previewing a
  parse no longer leaves the uploaded file behind.

### Changed
- The README states measured memory: 12 GB working, 8 GB floor, and that a
  Docker VM rather than the host is what counts.
- Saving an API key in Settings on a Docker install stores it in the database in
  plain text -- there is no OS keyring in a container. Now documented where the
  claim is made.

## [0.7.6] - 2026-08-23

### Fixed
- **Choosing a local model in Private mode had no effect.** The Study and Chat
  headers discarded it before the request went out, so the model you picked was
  never the model that answered. Private is the default mode, so this affected
  most installs.
- **Notes were never searchable by meaning.** Every note embedding failed and was
  logged as harmless, so a library could hold hundreds of notes and no vectors,
  and asking chat about your notes answered "nothing in your library matches".
  Existing libraries are repaired automatically on the next start.
- **A tag with a slash in it could be created and then never renamed or
  deleted** -- and the app creates those itself, turning "Science/Cell Division"
  into `science/cell-division`.
- **Cleaning up duplicate collection names failed with an error** instead of
  merging them.
- **Tag merge suggestions stopped appearing.** The scan that produces them died
  on a pair it had already suggested, and said so only in the log.
- **An answer could show a confidence chip reading "high|medium|low"** -- the
  model repeating the format it was asked for, shown as if it were a measurement.
- **Luminary now says so when a text model has never been measured for text** --
  at startup and in Settings. A shipped install was running the figure reader as
  its chat model, which nothing reported and only showed up as worse answers.
  The startup check also ran before your saved settings loaded, so a model chosen
  in Settings was invisible to every warning it makes.

### Changed
- **The HTTP contract suite is honest again.** Of 179 checks, 63 were failing
  against endpoints, response shapes and thresholds the product had deliberately
  moved on from; several asserted behaviour that had been removed on purpose,
  including one requiring admin routes to be reachable without credentials. Six
  more reported success while verifying nothing.

## [0.7.5] - 2026-08-23

### Fixed
- **A Hub card opens the document it names.** "Dive back in" could land on
  whichever document you had open last, because the reader wrote that one back
  over the incoming link before reading it.
- **"Regenerate (replace)" writes a different deck**, for a document, a note or
  a whole collection. It now draws on material the current cards were not
  written from -- measured on the reported document, nothing in common with the
  deck it replaced -- and reports when it delivers fewer cards than asked
  instead of quietly shrinking the deck. Your existing cards survive a run that
  produces nothing.
- **A collection's note cards are replaced rather than piled up.** Cards
  generated from a note did not record which note they came from, so a
  collection could not see them: every replace added a fresh batch on top of the
  old ones. Cards made before this still cannot be attributed and are best
  deleted by hand.
- **Imported web articles lost characters.** Box-drawing, dashes and anything
  else multi-byte could arrive as `��`. One measured article stored 34 damaged
  characters from a page that served none.
- **YouTube refused to import even with ffmpeg installed**, and told you to
  install the ffmpeg you already had. A tool installed by Homebrew or apt is now
  found; the app could only see its own directory before.
- **Media errors name everything that is missing**, and offer to install what
  Luminary can fetch, rather than stopping at the first item and printing a
  command to run elsewhere.
- **An imported video or recording can be read**, not only searched. Its
  transcript was stored without sections, so the reader said "No content
  available" for a document it had every word of. Documents added before this
  need re-importing.

### Changed
- **The document type is detected when you pick the file**, so you can correct
  it before adding rather than discovering it in the library afterwards.

## [0.7.4] - 2026-08-22

### Fixed
- **Delete confirmations had no visible Confirm button.** The `destructive`
  colour was missing from the Tailwind map, so every destructive style across
  41 files generated no CSS and the button rendered white on nothing.
- **Document type is detected again, and is now recorded.** Uploads were
  labelled "book" before they were read, which also switched detection off, and
  the type the pipeline did work out never reached the document's record — so a
  technical book was chunked correctly but filed as a novel.
- **YouTube links failed with only an exit code.** yt-dlp was five months
  stale, and the reason it gave was being discarded rather than shown.
- **Deleting a note logged a page of traceback** when the graph was busy.

## [0.7.3] - 2026-08-22

### Fixed
- **Plain text files no longer get invented section headings.** Paragraphs were
  named "Section 1", "Section 2" — labels nobody wrote, which since 0.7.2 could
  appear under "Source" beside a real quote.

### Changed
- **Reading progress is shown in sections you can count** — "2 of 22 sections"
  rather than a bare percentage, because that is how progress is measured.
- **"~N min left" removed.** It assumed a reading speed and treated sections as
  equal lengths, and nothing on screen said so.
- **Collection rows spell out what they count** instead of "18d · 24n · 39c".

## [0.7.2] - 2026-08-22

### Fixed
- **Reading was often not recorded at all**, so a document you had opened and
  read never appeared under "continue" and its progress stayed at zero.
- **Scrolling a document's contents list counted as reading it.** Only the
  reading pane counts now, and a section must hold the screen for five seconds.
- **Very long sections could never be marked read** — one measured document
  holds five million characters in a single section.
- **Citations name their section and page again**, and in library-wide answers
  each citation names the document it actually came from rather than borrowing
  the first one's title.
- **A cloud model chosen in Settings failed offline-style errors** no longer
  applies: with the network down, cached models now load from disk instead of
  reaching for huggingface.co and losing entity extraction.
- **"Documents touched this week" counted documents you added, not read.**

### Changed
- **The home page leads with a review session you can finish**, rather than a
  library-wide count of everything overdue.
- **Study time is shown as two labelled measures** — time on screen, and time in
  closed study sessions — instead of two numbers that disagreed.
- **"Fading" is now "Not opened lately"**, since notes do not decay.
- **Section summaries are no longer attached to answer context by default**
  (`QA_ATTACH_SECTION_SUMMARIES`); attaching them cost roughly a third of the
  passages the model sees at the current token budget.
- **README rewritten** to lead with what Luminary does rather than six install
  paths.

## [0.7.1] - 2026-08-21

### Fixed
- **Stepping through in-document search matches did nothing.** Results refetched
  in a loop that reset the match counter, and the jump resolved to a hidden pane.
- **Matches now step in reading order** and are highlighted in the text; search
  reaches sections beyond the first page of a long document.
- **Search has a visible icon and stays on the tab you are reading**, rather than
  ⌘F switching you to the section list.
- **The reader opens on the document**, with ingestion counts moved to Sections.
- **A cloud model picked in Settings answered "Ollama is not running".** An
  explicitly chosen model read its API key from the environment only, so a key
  added through Settings was ignored.
- **Private mode no longer offers cloud models**, and a cloud model chosen in
  another mode is not used while Private is active.
- **The model list comes from your own provider key** instead of a fixed roster,
  so newly released models appear.

## [0.7.0] - 2026-08-21

### Added
- **Progress metrics carry sample size, definition and basis.** A metric that
  can't be computed is reported absent, never defaulted.
- **Time on task**, measured by heartbeat sampling while a document is in view.
- **Library filter chips only show types with documents behind them.**
- **A Settings card flags when the running model differs from configured**,
  and switches only after the replacement finishes downloading.

### Fixed
- **Citations name the page printed on the sheet**, not a chapter's first page.
- **Study and the reader reach their own landing** instead of the last-viewed
  document.
- **The study streak shown is the stored one**, not a recompute that read zero
  for same-day study.
- **Mastery Score removed** (was an unweighted average); **Cards Mastered now
  counts mastered cards**, not correct answers.
- **PDF search no longer flickers**; zoom matches auto-fit's actual value.
- **Windows install now records the model it pulled**, matching install.sh —
  could silently disagree with what's on disk before.
- **install.sh fails fast when curl or make is missing**, not a raw shell error.
- **`docker compose --profile ai` / `make docker-run` actually works now** —
  the frontend build, backend boot, and model handoff to the app were all
  broken.
- **A developer's `.env` was baked into Docker image layers** in two build
  paths with no guard against it. Fixed in both; local images rebuilt.
- **An unreadable knowledge graph reports 503 with guidance**, not a crash.

### Changed
- **Add Content leads with a web URL**; the type picker collapsed to one line.
- **Article import owns the DOM** rather than a boilerplate remover.
- **Interactive articles render through the desktop webview on macOS** —
  Windows and Linux still use static fetch.

## [0.6.1] - 2026-08-11

### Fixed
- **The interface froze while a document was parsing.** Parsing ran inline on
  the single server worker — 44.9s for a 23MB PDF. In public mode the backend
  also serves the interface, so its lazy-loaded routes never arrived and nothing
  could navigate while a parse was in flight: clicks did nothing while hover
  still worked. Parsing now runs off the request path, and the same file takes
  3.96s.
- **Enrichment spent most of its time collecting links that did not resolve.**
  Web references now cover the 40 longest sections rather than every section,
  return three links deduplicated by URL, and no longer carry an excerpt that
  was never read from the page. On Designing Data-Intensive Applications this
  step took roughly 50 of the run's 80 minutes to produce 920 links, 836 of them
  dead.
- **A leftover `.env` refused to start the backend.** A key held over from
  another version, or an unedited copy of `.env.example`, failed startup
  outright with "Extra inputs are not permitted". Unknown keys and unrendered
  placeholders are now ignored.

### Changed
- Local model concurrency is sized from the machine rather than guessed: under
  24GB of memory one slot, otherwise two, with four available opt-in. Every
  install path derives it the same way, and the desktop shell passes one value
  to both the inference server and the backend so the two cannot disagree.

### Security
- The frontend dependency tree reports no known advisories. The notable one was
  a high-severity code injection in `lodash-es` (GHSA-r5fr-rjxr-66jc), reachable
  through the drawing canvas. The affected packages are pinned forward, so
  nothing is rolled back to a worse version to obtain the fix.

## [0.6.0] - 2026-08-09

### Added
- **The reader adapts to what you are reading.** A novel, a paper, a technical
  book and a transcript rendered through identical code, so no layout suited any
  of them. Seven reading profiles now pick typeface, line length, heading
  treatment and dividers from what the document is: prose sets in a serif at 66
  characters per line, technical material runs wider for code and tables, and a
  transcript renders its speakers as labels beside their turns.
- **Reading preferences.** Typeface, text size, line spacing, line width and a
  paper background, remembered across sessions. The profile picks the default;
  the preference always wins. Left on "auto" a preference keeps tracking the
  profile rather than freezing today's value.
- **The reader has a URL.** The open document stays in the address bar, so a
  reload returns to what you were reading instead of the library list.

### Fixed
- **The reader showed retrieval chunks instead of the author's text.** Sections
  longer than a stored cap fell back to re-joining the chunks built for search.
  Those cut mid-sentence and overlap, so the reader fabricated a paragraph break
  every few hundred characters and duplicated text at every seam. Reading text
  now comes from a lossless column, and the reader reports when a document
  predates it rather than passing the damage off as formatting.
- **Nothing invents a heading any more.** Three separate places did: whole lines
  of prose became headings, transcript utterances were stranded in them, and
  empty sections were filled with placeholder text. A section the source left
  unlabelled is now rendered without a heading.
- **Chapter openings are no longer stolen for the heading.** A chapter's first
  line was treated as a subtitle whenever it was short enough, which matched
  most hard-wrapped prose — and removed that line from the chapter.
- **EPUBs are read by chapter.** A book packing many chapters into one file
  showed a fraction of them, in both the contents panel and the summaries, and
  its text arrived with no paragraph breaks at all. Verse and epigraph blocks
  were near-invisible in light mode, and the book's own links navigated away
  from the reader mid-book.
- **PDFs have paragraphs.** Text was assembled line by line, leaving a whole
  chapter as one block; it now follows the page layout. Running headers and
  footers are dropped instead of appearing in the prose.
- **A large book opens in a minute and a half rather than seventeen.** Section
  summarisation ran on the path to readability while the progress bar reported a
  different stage, so ingestion looked hung. It now runs after the document is
  readable, and covers every section: summaries are looked up per section by
  chat, suggested questions, Practice and concept linking, so the previous
  grouping left most of a long book invisible to all of them.
- A local model chosen in Settings was ignored when a cloud provider became
  unreachable, silently switching models while offline.
- Opening a large document sent megabytes of duplicated section text.
- `make eval` always reported zero: it pointed at a port nothing listens on,
  and on failing to reach a backend it deleted entries from the committed
  golden manifest rather than saying it could not connect.

### Note
Documents ingested before this release keep their old structure until they are
re-added; the reader marks the ones affected.

## [0.5.0] - 2026-08-07

### Added
- **The reader is sharp on retina displays, and its panels move.** The PDF canvas
  sized its backing store in CSS pixels, so a 2x display upscaled a 1x bitmap and
  every glyph rendered soft; the backing store is now sized in device pixels. The
  reader layout was a fixed 60/40 split with no way to resize or hide either side,
  and both rails are now draggable and collapsible. Setup downloads are named
  rather than arriving as opaque files.
- **Background model work is visible.** A diagram-heavy book is roughly 22 minutes
  of local vision inference, and because it runs on the GPU it never showed in CPU
  time — nothing in the interface said it was happening. A status pill now reports
  what is being enriched and how much is left, and stays silent when there is no
  work.

### Changed
- **The mastery heatmap issues 4 queries instead of 861.** It ran one query per
  section plus three per cell; three grouped reads now feed an in-memory join,
  with identical output. Genuinely blocking I/O elsewhere was moved off the event
  loop.
- **Internal structure.** Domain exceptions and repo helpers moved into the repo
  layer, error-handling rules are enforced rather than documented, graph failures
  are surfaced instead of swallowed, and the duplicated FTS sanitiser and
  fire-and-forget helper were collapsed into one each.

### Fixed
- **Ask answers the question instead of grading you.** A question phrased for
  analysis rather than lookup ("To what extent can Lloyd's algorithm be
  effective when...") reached the intent classifier's LLM fallback, which
  labelled it `teach_back` — the mode that treats the message as a learner's
  explanation of what they understand. The question was graded as an
  explanation nobody wrote, so the reply was an empty "what you got right /
  misconceptions / gaps" card. The interactive modes (teach back, socratic,
  the two notes modes) are only ever correct when the user's own phrasing asks
  for them, and that phrasing is already matched by keyword ahead of any LLM
  call, so the LLM no longer gets to choose them at all: it picks among the
  retrieval strategies, and anything else falls back to a plain lookup.
- **The local model stops reloading itself mid-conversation.** Ollama keys a
  loaded runner on its context window, so a call asking for a different one
  unloads llama-server and loads it again. Luminary asked for three different
  windows — 2048 by default, 4096 for the chat answer, 8192 for summaries and
  flashcards — which made a single chat turn reload the model twice, and a
  question asked while a document was still being enriched reload it
  repeatedly. Measured at ~1s per reload on an idle machine, and far worse
  under the GPU contention of an active ingest, where intent classification
  alone was observed taking 16s. There is now one window for every local call.
- **The transparency panel names the strategy that actually ran.** The routing
  table was written out twice and the copies had drifted, so a notes-gap
  question was reported as "search" while the notes-gap path answered it.
- **The suggested questions read like questions again.** The chips offered on a
  document were exam prose — "To what extent can Lloyd's algorithm be effective
  when applied to non-symmetric distance measures?" — and the phrasing was
  manufactured by our own prompt, which named the Bloom taxonomy level it
  wanted ("6 questions at level 5 (Evaluate)"). A small local model does not
  infer a pedagogy from that label; it copies the register the word belongs to.
  Those same phrasings were then what tripped the intent classifier into
  grading them. The level now picks plain-language guidance and the taxonomy
  word never reaches the model. Three further causes fixed alongside it: the
  depth ladder ran backwards, opening at the hardest level on a document you
  had never read and getting shallower as you engaged, so it now starts easy
  and climbs; generation was grounded on a summary, which let questions
  presuppose framings the document never makes, so it now uses real passages
  sampled across the whole document; and previous questions were injected
  verbatim under "avoid these", handing the model dozens of exam-phrased
  exemplars to imitate, so they are now reduced to bare topic words.
- **Suggested questions were mostly not being generated at all.** Local models
  routinely emit six well-formed JSON objects and then stop without closing the
  array. Both parse paths needed that closing bracket, so those responses
  scored zero candidates and fell back to the canned templates — silently, and
  often enough that the feature looked switched off. Whole objects are now
  salvaged from an unterminated array, which took the LLM path from 0 of 6
  attempts to 4 of 6 on the same document; the remaining two are the duplicate
  filter working as intended. The empty-candidate case is now logged with the
  counts that tell a parse failure apart from an exhausted question pool.
- **The contents panel lists sections you can actually navigate to.** Equations
  and anchor ids were being picked up as headings; unusable headings are now
  relabelled rather than dropped, and a bookmark's real heading is recovered from
  the page it points at.
- **The machine stops running hot after a failed enrichment.** Startup reset every
  failed job to pending on every launch, so a job that failed deterministically
  re-ran its model on each boot for the life of the install. Boot-time retries are
  now bounded.
- **The Linux from-source install completes.** The path stopped short of a working
  installation.

### Security
- **SQL injection closed in keyword search.** The `document_id` query parameter was
  interpolated into an FTS5 statement unescaped; that call and four sibling `IN`
  lists now use bound, expanding parameters. Security and async lint rules are
  enabled in CI, the unsandboxed `code_executor` route was removed, and Mermaid
  rendering moved from loose to strict (loose permits raw HTML in labels).

## [0.4.0] - 2026-08-05

### Added
- **Models and optional components are managed from Settings.** The catalogue was
  rendered only by the first-run setup screen, so after that first pass there was
  no way to install the vision model, speech-to-text or ffmpeg — and no way to
  remove one. Settings now lists every component with its size, licence and what
  it enables, and installs or removes it in place. The local chat model and the
  vision model are also settable there: both were read from config with no UI, so
  a model the user installed could not be put to use without editing `.env`. An
  empty choice means "use the configured default". The drawer widened from 400px
  to accommodate the catalogue rows.

  This also closes a disagreement in what the app reported: `active_model` for
  private mode was the *first* model Ollama happened to list, while
  `get_effective_routing()` used `LITELLM_DEFAULT_MODEL`. Both now resolve
  through the same setting.

### Fixed
- **The hub now shows the documents you have added.** Every document-driven
  section of `/home/overview` — recent items, continue reading, fading, the
  today action, and the recommender's stalled-reading candidate — reads
  `content_activity`, and nothing wrote a row when a document was ingested. The
  table was only ever written on a read past 10%, a note edit, or a flashcard
  event, so a library of freshly added documents produced an empty hub. Ingestion
  now records the add on reaching `stage='complete'` (not on upload — a failed
  ingest must not surface as something to pick up), and a data-only Alembic
  revision backfills existing libraries from `documents.created_at`. Separately,
  the hub's own emptiness check counted `recent_tags`, which the auto-tagger
  populates for every document — so the first-run guide became unreachable the
  moment anything was ingested and the page rendered its full layout with every
  section empty. Tags no longer count as something to act on.
- **Dropping a file on the window adds it.** Tauri's `dragDropEnabled` defaults
  to true and was never disabled, so the native window layer captured the OS
  drop before it could become a DOM event: the HTML5 drop handler could not fire
  in the packaged app at all, and nothing bridged the native event back to the
  webview. `disable_drag_drop_handler()` on the window builder lets the drop
  through. The only drop target also lived inside the Add Content dialog, so
  dropping on the app was never wired up either; the dialog is now mounted once
  app-wide and opened by a window-level drop zone with the file staged and its
  type pre-detected. A file that cannot be read says so instead of vanishing —
  including audio and video, which were refused silently when the transcription
  component was not installed, and which now offer the install.
- **A failed page render is legible instead of blank.** Pages are `lazy()` behind
  `Suspense` with no error boundary above them, so a render throw or a chunk that
  failed to load unmounted the tree to a white screen with nothing logged. Routes
  are now wrapped in a boundary that shows the error and offers a reload.
- **The shell installers now install the `full` dependency group, so URL
  ingestion works.** `bootstrap.sh`, `install.sh` and `install.ps1` synced
  `--no-default-groups` alone, which drops `full` — trafilatura, cloudscraper,
  yt-dlp and tree-sitter. The result was an install that came up healthy and
  refused every URL with "URL article extraction requires the 'full' dependency
  group" (issue #40). Only the macOS bundle was correct, because
  `stage_python.sh` already built `--no-default-groups --group full`. Both flags
  are load-bearing and are now pinned together by
  `test_every_installer_resolves_the_full_dependency_group`: `--group full`
  alone re-resolves `dev`, whose arize-phoenix pulls a source-built sqlean-py
  that fails against any interpreter the lockfile was not resolved for — which
  is what the error message itself used to recommend.
- **A link to a PDF is now ingested as that PDF.** `/ingest-url` sent every
  non-YouTube URL to the article extractor, which fetches HTML and strips
  boilerplate. Pointed at a PDF on a code host — a URL that serves a file
  *viewer* — it could not fail loudly: it stored the page chrome (navigation,
  sign-in prompts, product blurbs) as a document with a plausible title and none
  of the file's content, and reported success. `remote_source` now rewrites
  GitHub and GitLab `blob` URLs to their raw form, then decides from the
  response what was actually served: `%PDF-` magic bytes rather than the
  declared type, because hosts serve PDFs as `application/octet-stream`. A PDF
  goes down the same path as an uploaded one (same format, same content hash,
  same parser, `content_type='technical'` for `classify_node` to resolve).
  Markup is left to the article extractor, and a recognised file type that
  cannot be ingested from a link is refused with 415 instead of being parsed as
  HTML. The body is read once — `aiter_bytes()` is not restartable — and the
  verdict is taken from the first 8KB so a payload that will be rejected is
  never downloaded whole.
- **An uninstalled model no longer reports as failed enrichment.** Ollama
  answers a request for a model it does not have with 404 and
  `{"error":"model 'X' not found"}`, which litellm wraps as
  `APIConnectionError` — the same type as the server being down. Documents
  containing figures therefore showed "Enrichment failed" on a fresh install,
  after three pointless backoff retries, with a log line telling the user to
  check that Ollama was running; it was, and the vision model had simply never
  been pulled. `missing_model_from()` reads the model name out of the message,
  `component_for_model()` maps it to the component that installs it, and such a
  job is now `skipped` with an actionable message and no retries. The vision
  model is also a startup phase, so the setup screen offers an install button
  for it — previously it was a non-default component reachable from nowhere in
  the UI. Skipped jobs are re-queued when a component finishes installing and
  again on the next restart.
- **`bootstrap.sh` reports why startup failed.** The wait was 90 seconds, which
  is under a cold first boot: uvicorn writes nothing until `app.main` finishes
  importing torch, lancedb and the NER model, so the installer declared failure
  for an install that was still starting and pointed at a log file launchd had
  not created (issue #39). The wait is now 300s (`LUMINARY_BOOT_TIMEOUT`) with
  progress every 30s, and on failure it prints launchd's state, the log tail if
  there is one, and — when there is not — imports the backend in the foreground
  so the traceback has somewhere to go.
- **The notes preview now tracks the editor properly, at any zoom level.** Scroll
  sync mapped one pane onto the other with a single global ratio
  (`scrollTop / scrollMax`). That ratio is only correct at the very top and the
  very bottom: the editor is monospace with one row per source line, while the
  preview is serif prose whose block heights vary with headings, list spacing,
  images and KaTeX — three tight source lines can render as one wrapped
  paragraph while a five-item list expands into something far taller. Pixels per
  source line therefore differ by region, and the preview drifted further behind
  the more the two diverged. Browser zoom made it worse because it rewraps the
  two panes by different amounts, and because integer `scrollHeight`/
  `clientHeight` arithmetic rounds at fractional zoom.

  Sync is now line-anchored. A rehype plugin stamps each rendered block with the
  markdown line it came from, and a position converts between panes by
  interpolating between the anchors bracketing it, so every region uses its own
  measured pixels-per-line instead of a document-wide average. Offsets come from
  `getBoundingClientRect`, which is sub-pixel and therefore zoom-correct. A
  `ResizeObserver` re-syncs on zoom, window resize and splitter drags — none of
  which change the note text, so the existing content-change effect never saw
  them. Anchors are cached against a cheap signature rather than re-measured on
  every scroll event. Notes split around diagrams keep one continuous line axis.
  Previews without anchors (the blog dialogs, which wrap theirs in extra chrome)
  fall back to the previous proportional behaviour.
- **PDFs whose figures are drawn rather than embedded now have a visual layer.**
  A paper typeset from LaTeX draws its figures with path operators, so
  `page.get_images()` returns nothing and the document previously extracted zero
  images no matter how many figures it contained. When a page yields no raster
  image, its drawing primitives are now clustered into figure regions on a coarse
  occupancy grid and rasterized at 150 DPI. Primitives spanning the page (a
  background wash, a page border) are excluded from clustering first — they would
  otherwise bridge every figure into one whole-page region that the size guard
  then discards, losing the real figures with it. Blank renders are dropped before
  they cost a vision call. Off by `PDF_VECTOR_FIGURES=false`; capped at 4 figures
  per page and 300 per document.
- **Image extraction degrades honestly instead of failing the job.** A PDF that
  cannot be opened (encrypted, truncated) left the document stuck mid-enrichment.
  Extraction is now best-effort and runs off the event loop via `asyncio.to_thread`
  — rasterizing a large PDF is seconds of CPU that the single-worker server used
  to spend blocking every concurrent request. The reason a document has no figures
  ("extraction failed …", "No images found") is recorded on the enrichment job
  rather than presenting as a silently empty gallery.
- **A truncated vision response no longer becomes the image's description.** A
  local vision model that runs out of tokens mid-JSON used to have its half-written
  object stored verbatim as the description text. `salvage_llm_json_object()`
  now recovers the keys the model completed; when nothing is recoverable the
  description is left null so the next `image_analyze` job retries the image
  instead of indexing an unusable body. Repeated labels are deduplicated so one
  looping block name cannot crowd out every other label.
- **`POST /documents/{id}/images/reextract`** re-runs extraction on an
  already-ingested document, so a library picks up extraction improvements without
  re-uploading. Deduplicates on content hash; returns the in-flight job if one is
  already queued.

- **The Map's Tags view no longer stalls for ~7s** (and neither does anything
  else that happens to run alongside a graph query). Kuzu is synchronous, and
  the `/graph` handlers awaited it directly on the event loop; with a single
  uvicorn worker that stalls *every* concurrent request. A 2ms `/tags/graph`
  measured **8.5s** sitting behind one all-library `/graph` traversal. The graph
  handlers now go through `asyncio.to_thread` (safe: `ThreadSafeKuzuConnection`
  already serializes execution under an RLock). Tags renders in ~0.6s, down from
  ~7.1s; `/tags/graph` alongside `/graph` drops from 8.58s to 0.034s. `/graph`
  itself is still slow (~8s for 4.3k nodes) — it just no longer blocks the app.
  I-2 extended to cover Kuzu, not just LanceDB.

### Security
- **Frontend dependency advisories: 38 → 6.** `npm audit fix` cleared the
  in-range ones — `postcss`, `vite`, `immutable`, `js-yaml` (high), plus
  `dompurify`, `esbuild`, `mermaid` and `@babel/core`. `react-router-dom` moved
  6 → 7.18.2, closing both open-redirect advisories (protocol-relative `//` and
  backslash in `<Link>`/`useNavigate`); the app uses only the component and hook
  API, which is unchanged across that major.

  The 6 that remain have no non-destructive fix and are accepted knowingly:
  - `lodash-es` (×3) and `nanoid`, reached only through
    `@excalidraw/excalidraw` → `mermaid-to-excalidraw`. Excalidraw 0.18.1 is the
    latest release; npm's only offered "fix" is a **downgrade** to 0.17.6.
  - `brace-expansion` DoS under `openapi-typescript` (7.13.0, also latest; the
    offered fix is a downgrade to 6.x). Dev-only — it runs on our own schema
    during `make regen-api-types` and ships nothing.
  - `react-router` RSC-mode CSRF, which arrived *with* 7.18.2 and has no fixed
    release. It applies only to React Server Components mode; this is a static
    SPA with `BrowserRouter` and no server runtime. Downgrading to dodge it
    would reinstate the two open-redirects that do apply.

### Changed
- **Chat contradiction lookup filters in Cypher instead of Python.** The
  per-answer contradiction-context step scanned *every* SAME_CONCEPT edge in the
  library and built a Python dict for each, only to keep the ≤3 contradictions
  touching the in-scope documents. New `get_contradiction_edges_for_docs(doc_ids)`
  pushes the contradiction + doc-scope filter into the query, so only matching
  rows cross into Python. Proven equivalent to the old full-scan-then-filter over
  20 random doc-sets on the live graph. Kuzu has no index on `source_doc_id`, so
  the edge scan is still O(edges); what this removes is the per-edge Python
  materialization, which is what actually grew with library size.

### Removed
- **The Map's Learning Path view.** It required typing an exact concept name
  before it would render anything, and returned a chain only for entities with
  `PREREQUISITE_OF` edges — so in practice it was an empty canvas asking for
  input. Gone with it: `GET /graph/learning-path` (the Map was its only caller),
  the start-entity sidebar input, the prerequisite breadcrumb in the node
  popover, and the LP graph builder/types/overlays. Prerequisite edges are
  untouched — they still render as the Map's Prerequisites layer, and the
  prereq-chain traversal still backs the FSRS study path (`GET /study/path`).

### Changed
- **Two surface modes replace the public/labs/dev tiers.** One knob —
  `LUMINARY_MODE=full` (default; what `make luminary` runs — every feature on,
  including the Map, which returns to the learner rail as a nav tab) or
  `LUMINARY_MODE=public` (Docker/installers — curated learner surfaces served
  with the API under `/api` on one port). The old `LUMINARY_SURFACE_TIER` /
  `VITE_SURFACE_TIER` variables, the Settings → Labs toggle panel, the
  `labs_enabled` runtime setting, and `GET /settings/surface` /
  `PATCH /settings/labs` are gone; the surface manifest is now v2 (`mode` key).
  The backend `labs` dependency group is renamed `full`.
- **Evals consolidated on the Quality console.** The Monitoring page keeps
  Overview / Traces / Mastery; its stale Evals tab (pre-rebaseline RAGAS panels
  and `scores_history` charts) is removed along with `GET /monitoring/evals`,
  `GET /monitoring/eval-history`, and `GET /monitoring/evals/regressions`.
  Eval runners now store results via `POST /evals/store` (moved from
  `/monitoring/evals/store`).
- **Notes editor redesign** — the note editor is now always-live (no read/edit
  mode split) with autosave and draft safety: closing a note flushes instead of
  discarding, and empty auto-created drafts are deleted with a toast. The raw
  textarea is replaced by a CodeMirror 6 markdown editor (syntax highlighting,
  list/task/quote continuation, Ctrl/Cmd+B/I, paste-image upload). A `/` slash
  menu inserts blocks (headings, lists, tables, code/math, mermaid templates,
  Excalidraw), replacing the old toolbar; image sizing is a click popover on
  rendered images. `[[` links notes with server-backed autocomplete, rendered
  links are navigable, and every note shows a backlinks panel. Existing notes
  open at a deep-linkable `/notes/:noteId` page with an outline rail for
  structured notes; quick capture (Notes "New", reader selection/section notes)
  goes through a compact autosaving composer with an "open full note" hatch.
  Metadata (tags/collections/source docs) moved to a collapsible full-height
  properties rail; a reading view (Cmd/Ctrl+E) renders distraction-free serif.

### Removed
- Notes: legacy `group` list filter UI, the read-mode/edit-mode state machine,
  the markdown toolbar (image-spec buttons + mermaid quick-insert/cheat sheet),
  and the orphaned `LinkAutocomplete`/`NoteReaderSheet` components.

## [0.3.3] - 2026-08-05

The macOS app now explains itself when it cannot start, and no longer leaves
processes behind. Nothing about the library or its contents changes, and this
release carries no database migration.

### Fixed
- **A failed startup is visible instead of a frozen screen.** Three defects
  combined into one symptom: `withGlobalTauri` was absent so the splash threw
  before registering any listener and no boot event had ever reached it; boot
  events were fire-and-forget, so a failure occurring before the page finished
  parsing reached nobody; and nothing was written to disk. The splash now also
  pulls the last state on load, and any error in the page lands in the failure
  state rather than freezing it.
- **The engine dying is reported immediately, with its own output.** uvicorn runs
  application startup before it binds a socket, so a failed migration or a bad
  data directory meant the port never opened — indistinguishable from a slow
  start for three minutes, after which the message named only the timeout. The
  shell now watches for the port, for the process exiting, and for the deadline,
  and reports the exit status with the tail of what the process printed. A dead
  backend surfaces in well under a second.
- **Nothing is stranded when the app crashes or is force-quit**, which never
  delivers an exit event. Both children are spawned into their own process groups
  and signalled as a group (catching Ollama's model runners), shutdown is
  SIGTERM then SIGKILL so SQLite can checkpoint, the backend stops itself if the
  shell disappears, and anything still left is reaped on the next launch. Reaping
  matches on executable path rather than pid alone, so a recycled pid can never
  cause an unrelated process to be killed — including your own `ollama serve`.
- **Launching an already-running Luminary brings it forward.** Spotlight and the
  Dock now unminimize and focus the existing window instead of appearing to do
  nothing.

### Added
- **A log at `~/Library/Logs/Luminary/luminary.log`**, rotated, carrying both the
  shell and the bundled processes. Deliberately outside the library, so an
  unwritable library is itself something that can be logged.
- **A one-click bug report from the startup screen.** It opens a pre-filled
  GitHub issue in the browser; the full text is shown first and nothing is sent
  until you submit it yourself. Home directory paths, account names, e-mail
  addresses and anything shaped like an API key are removed first, which is
  covered by tests.
- **Startup checks before anything is launched:** the installation is verified as
  complete, and low disk space is called out rather than failing partway through
  a model download.
- **`scripts/macos/uninstall.sh`**, which the app install never had. It asks
  separately before touching your library and keeps it unless you confirm.

### Changed
- The webview is no longer permitted to open URLs at all; the browser and Finder
  are opened from the shell itself.
- `make desktop-app` refuses to build against an incomplete or stale payload, and
  CI now builds, lints and tests the desktop shell on macOS — it previously had
  no automated coverage of any kind.

## [0.2.2] - 2026-06-30

### Fixed
- **Docker: Ollama unreachable + no model** — `docker-compose.yml` set `OLLAMA_HOST`
  but the backend reads `OLLAMA_URL` (default `127.0.0.1`, i.e. the app container),
  so the app never reached the `ollama` sidecar. Now sets `OLLAMA_URL=http://ollama:11434`.
  Added a one-shot `ollama-pull` service that fetches `llama3.2` into the sidecar on
  first `--profile ai` start (it previously started empty). README documents recovery
  when Ollama isn't running (native and Docker).

## [0.2.1] - 2026-06-30

### Fixed
- **Docker served a blank "Frontend not built" page** — the image built the SPA but
  copied it to `/app/frontend/dist`, while the prod server resolves
  `/frontend/dist` (`__file__`=/app/app/main.py → parents[2]=/). The Dockerfile now
  copies dist to `/frontend/dist`, so `docker compose --profile ai up` serves the app.
- **Intel Mac install guidance** — `scripts/install.sh` now fails fast on macOS
  x86_64 (no native `lancedb` wheel) with a clear pointer to Docker, instead of
  dying on a cryptic uv resolver error. README split the macOS quick-start into
  Apple Silicon (native) and Intel (Docker).

## [0.2.0] - 2026-06-30

### Changed
- **Public surface trimmed to the learning wedge** — the Map/graph view (`/viz`)
  moves from `public` to the `labs` tier. It no longer ships in the public bundle
  (the page chunk is build-stripped), the "View in graph" document action is hidden
  when Map isn't available, and a stale `/viz` deep-link on a public build redirects
  home silently. Map remains available on `labs`/`dev` builds.
- **Honest first-run for the local model** — `/settings/llm` now reports
  `ollama_reachable`, letting the first-run guide and the global banner tell
  "Ollama isn't running" apart from "Ollama is up but no model is pulled," each with
  the right command. `scripts/start.sh` prints a non-fatal pre-flight hint when the
  model is missing.
- **Calibration is now session-level** — the predict-vs-grade match tally carries
  across "Start Next Set" instead of resetting to zero, so the moat metric never
  silently disappears mid-session.
- **Notes view roomier** — the note grid drops from three dense columns to two
  larger, well-spaced cards (bigger padding, larger title/body), so the most recent
  notes fill the first screen and the rest are a scroll away.
- **Notes search filters in place** — searching notes now renders the matches as the
  same cards in the same grid (FTS/semantic relevance order) instead of switching to
  a separate scored-list view.
- **Chat sessions can group by document** — a Recent / By document toggle in the chat
  list; "By document" buckets each conversation under its source document's title
  (with Library-wide and Unknown-document buckets).

### Added
- **Theme persistence** — dark/light/system preference persists across reloads
  (`lib/theme.ts` + a pre-paint script in `index.html`, no flash) and is settable
  from Settings → Appearance, in addition to the nav-rail shortcut.
- **New brand mark** — the Luminary lantern artwork (background removed, light/dark
  frame variants so it stays visible on either theme) replaces the old glyph in the
  nav rail, hub header, About dialog, and first-run, and ships as the browser favicon
  (replacing the default Vite mark).

### Fixed
- **Spurious "document still processing" banner** — Study/learning surfaces showed
  a "a recently selected document is still processing — showing X in the meantime"
  fallback notice even when nothing was selected (`activeDocumentId` isn't persisted;
  only `lastReadyDocumentId` is). `useEffectiveActiveDocument` now flags a fallback
  only when an in-progress doc was actually active, so defaulting to the last-ready
  doc is silent.
- **Rendered-markdown typography** — the shared markdown renderer now has two modes:
  a compact sans body for chat answers (matches the UI chrome) and a roomy serif
  reading body for notes/long-form. Fixes chat answers reading in a mismatched serif
  while keeping notes in the serif reading font.
- **Prod SPA fallback no longer 500s** — `serve_spa` returns a clean 503 when
  `dist/index.html` is missing (unbuilt or mid-rebuild) instead of raising a
  FileResponse stack trace at the user.
- **`bg-card` surface token defined** — `--card`/`--card-foreground` were never
  declared and `card` was never mapped in the Tailwind config, so `bg-card` was a
  silent no-op app-wide. Defining it (light + dark) gives every card surface its
  intended background; in particular the chat answer bubble no longer renders light
  text on a white card in dark mode.
- **Dark-mode legibility across public surfaces** — hardcoded light-only tints
  (grade buttons, quality/status badges, content-type chips, error/empty cards,
  chat bubbles) gained dark variants, so no surface renders pale chips or white
  cards in dark mode.
- **Grade-button accessibility** — Again/Hard/Good/Easy now carry distinct icons
  and `aria-label`s, so they're no longer distinguished by color alone.
- **Duplicate "Today" hero** — the Library hero is now a quiet continue-reading
  affordance; the Hub owns the single recall CTA (due-card count stays in the
  Library stats bar).

## [0.1.17] - 2026-06-02

### Added
- **Corporate Proxy Support on Windows:** Added `UV_SYSTEM_CERTS` configuration to `scripts/install.ps1` to trust native OS certificates and resolve SSL/TLS `UnknownIssuer` handshake errors. Added `UV_INSECURE_HOST` bypass fallbacks for PyPI.

### Changed
- **Default LLM model to Llama 3.2 3B:** Replaced `gemma4` (9.6 GB) with the highly optimized `llama3.2` (~2.0 GB) chat model to run fast on standard laptops.
- **Optional Vision Model:** Made the `llava:7b` vision model (4.7 GB) optional and disabled it by default in the public installation scripts (`install.sh` and `install.ps1`), reserving it exclusively for the `image_enrichment` labs feature.
- **Node.js Version Guard on Windows:** Updated `scripts/install.ps1` to verify Node.js is >= 20. Older versions are automatically upgraded to avoid NPM v6 lockfile parsing crashes.
- **Evaluation Dialog Defaults:** Updated dataset generation and evaluation runner UI dialogs to use `llama3.2` as the default model.
- **Documentation:** Updated `README.md` with new model details, sizing information, and a note on how to pull and switch to alternative local or cloud models.

### Fixed
- **CI Config Test Isolation:** Isolated `test_settings_defaults` in `tests/test_config.py` from active shell/workflow environment variables to prevent false test failures.


## [0.1.0] - 2026-05-31

> **Note:** date updated from 2026-05-29 to reflect final polish shipped before tag.

### Fixed (post-release polish — 2026-05-30/31)

#### Navigation & UX
- **Back navigation** — every contextual `navigate()` call across Hub, Library,
  Search dialog, Collections, and document action menus now carries
  `state:{from:pathname}`. Study, Notes, Chat, Viz/Map, Progress, and
  DocumentReader all render a context-labelled Back button ("Back to Study",
  "Back to Collection", etc.) when reached from an explicit action.
- **Session resume from reader** — clicking "Open in reader" from a flashcard
  source passage saves the session to the store; returning to Study auto-resumes
  the exact session via `prepareStudySession(resumeSessionId)`.
- **Collection context on Hub** — "Start N-card session" and "Worth revisiting"
  cards correctly scope the Study session to the displayed collection/document and
  clear stale `lastReadyDocumentId` fallback from the DocPicker.
- **⌘K search + shortcut navigation** — search results and `⌘Shift+N` now pass
  `from` state; Notes/Study labels update contextually.
- **Fallback warning** — "still ingesting" banner in Study now names both the
  in-progress document and the fallback being shown; includes a "Clear selection"
  link.

#### References panel
- Generalised reference enricher to all document types (philosophy, history,
  science, literature) with per-domain source guidance. New `academic` and
  `encyclopedia` source-quality tiers. Job-status endpoint (`GET
  /references/documents/{id}/job-status`) drives in-panel progress/retry states.

#### Hub
- `TodayAction` carries `collection_id/name/color/scoped_count`; hero CTA
  surfaces the most active collection by name.
- `ActiveCollection` exposes `due_card_count` for the active-projects grid.

#### Quality / maintainability
- Extracted `useBackNavigation()` hook — eliminates 7 sites of copy-pasted
  fromPath/backLabel/canGoBack logic.
- Removed `any`-typed filter construction in `SessionManager.onContinueTeachback`.
- Library delete mutations now show success/error toasts.
- `test_overview_tag_chips_union_doc_and_note_tags` marked `@unstable` (ordering
  flake under GLiNER memory pressure, same class as pre-existing unstable tests).

## [0.1.0] - 2026-05-29

First public release. Luminary is a local-first learning app: upload a document,
get a cited chat, and review it on an FSRS schedule — all on your own machine.

### Added

#### Learning product
- **Library** — upload PDFs/text/EPUB, auto-summaries, and a document reader with
  per-document reading position.
- **Study** — FSRS-scheduled flashcard review with auto-generated cards.
- **Ask** — retrieval-augmented chat with inline source citations; per-document and
  per-collection scoping; chat sessions.
- **Notes** — note capture with annotations, references, and clips linked to sources.
- **Map** — knowledge-graph visualization of documents, sections, and concepts.
- **Progress** — mastery and review-streak tracking.
- **Luminary hub** — activity-driven home surface tying the above together.
- **Collections** — workspaces that group documents, with library rails and a
  collection study dashboard.
- **Tags** — auto-tagging pipeline with cross-content merge and scoped tag counts.
- **Unified search** (Cmd-K) across documents, notes, and tags.

#### Privacy & models
- Local-first by default via Ollama; optional cloud routing (OpenAI / Anthropic /
  Google) with keys stored locally. Private / Hybrid / Cloud modes.

#### Release & packaging
- **Tiered surface manifest** (`surface-manifest.json`) — a single source of truth
  gating every router and UI surface as `public | labs | dev`, consumed by both
  backend and frontend.
- **Labs drawer** — opt-in experimental features (Feynman/Teach-back, YouTube/audio
  ingest, web search, code execution, image enrichment, and more) hidden by default
  and toggled in Settings on `labs`/`dev` builds.
- **Tiered install** — `labs`/`dev` are optional dependency groups; the public
  profile installs a minimal footprint (`uv sync --no-default-groups`).
- **Build-time strip** — `dev`-tier code (Quality, Admin, Monitoring) is excluded
  from public/labs bundles entirely.
- **Single-port production runtime** — `LUMINARY_MODE=prod` serves the built SPA and
  the API (under `/api`) on one port with no CORS. `make build` and `make start`.
- **CI lints** — manifest schema + coverage checks ensure every router and page
  declares a tier.
- **One-command install** — `make install` idempotently provisions uv, Node,
  Ollama, pulls default models, and builds the app.
- **Docker** — single-image multi-stage build + `docker-compose.yml` with an
  optional Ollama sidecar (`--profile ai`).

#### Learner-science features (Phase 3.2)
- **Mastery rings** on every `DocumentCard` — weighted FSRS stability as a
  visual progress indicator; "Weakest first" sort in the library.
- **Decay-debt widget** on the hub — surfaces documents with cards approaching
  the FSRS forgetting threshold.
- **Calibration delta tracking** — predict your grade before flipping (Know it /
  Unsure / Blank); match rate tracked weekly and shown on the Progress tab.
- **Session shape** — study queue sorted warm-up → engage → reflect; phase
  label in the session header.
- **Ask panel in ⌘K** — quick Q&A from any tab with Socratic mode (LLM asks a
  probing question before answering) and inline citations.
- **Chat auto-scope** — mentioning a document title in a question automatically
  scopes the answer to that document.

[Unreleased]: https://github.com/nupsea/luminary/compare/v0.11.2...HEAD
[0.11.2]: https://github.com/nupsea/luminary/releases/tag/v0.11.2
[0.11.1]: https://github.com/nupsea/luminary/releases/tag/v0.11.1
[0.11.0]: https://github.com/nupsea/luminary/releases/tag/v0.11.0
[0.9.0]: https://github.com/nupsea/luminary/releases/tag/v0.9.0
[0.8.28]: https://github.com/nupsea/luminary/releases/tag/v0.8.28
[0.8.24]: https://github.com/nupsea/luminary/releases/tag/v0.8.24
[0.8.2]: https://github.com/nupsea/luminary/releases/tag/v0.8.2
[0.8.0]: https://github.com/nupsea/luminary/releases/tag/v0.8.0
[0.7.9]: https://github.com/nupsea/luminary/releases/tag/v0.7.9
[0.7.0]: https://github.com/nupsea/luminary/releases/tag/v0.7.0
[0.6.1]: https://github.com/nupsea/luminary/releases/tag/v0.6.1
[0.6.0]: https://github.com/nupsea/luminary/releases/tag/v0.6.0
[0.5.0]: https://github.com/nupsea/luminary/releases/tag/v0.5.0
[0.4.0]: https://github.com/nupsea/luminary/releases/tag/v0.4.0
[0.3.3]: https://github.com/nupsea/luminary/releases/tag/v0.3.3
[0.2.2]: https://github.com/nupsea/luminary/releases/tag/v0.2.2
[0.2.1]: https://github.com/nupsea/luminary/releases/tag/v0.2.1
[0.2.0]: https://github.com/nupsea/luminary/releases/tag/v0.2.0
[0.1.0]: https://github.com/nupsea/luminary/releases/tag/v0.1.0
