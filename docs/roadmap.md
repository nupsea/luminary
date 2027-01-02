---
description: What is built, the features coming next, and what will never be built. The single place to look before proposing work. Defects live in the issue tracker, not here.
---

# Roadmap

Every other doc in `docs/` describes something that **exists**. This file is the only one that
describes work that does not, and it is the only place where status lives.

The rule that keeps it honest: **an implementation plan is deleted once its work ships.** The
code plus its live contract doc is the record; git history holds the plan. A shipped spec left
lying in `docs/` is indistinguishable from a live contract to anyone reading the tree for the
first time, and that ambiguity is more expensive than the plan is worth.

**Defects are issues, not roadmap items.** This file had drifted into a defect log against its
own rule; on 2026-08-29 the nine that were left moved to the tracker
([#95](https://github.com/nupsea/luminary/issues/95)–[#103](https://github.com/nupsea/luminary/issues/103)),
along with the evidence each carried. The test-suite quarantine lives in
[#50](https://github.com/nupsea/luminary/issues/50).

What belongs here is a **feature large enough to change what Luminary is for** — something a
user would notice arriving, that needs a decision before it needs code. Each entry says what
already exists, because the hard part is usually a constraint rather than the build.

## Shipped

The named doc is the live contract. The plan that produced the work is gone.

| Capability | Where its contract lives |
|---|---|
| Frontend lint as a CI gate | `Makefile` `ci` target, `frontend/eslint.config.js` |
| Six-layer architecture, stores, surface modes | `architecture.md` |
| The hard invariants | `invariants.md` |
| Backend implementation patterns | `patterns.md` |
| Ingestion + reading (all 4 reader phases) | `universal-reader.md` |
| Hybrid retrieval: RRF, cross-encoder rerank | `retrieval-funnel.md` |
| Concepts, mastery, the studyable atom | `concepts.md`, `concepts.md` |
| Study orchestration, `POST /study/assemble` | `two-lane-model.md`, `study-launcher.md` |
| Signed macOS `.app`, notarized DMG, release flow | `desktop-bundle.md`, `releasing.md`, `releasing.md` |
| Client-side routing verification | `patterns.md` |
| Notes: CodeMirror 6 editor, wiki-links, backlinks | `architecture.md` (nav section) |
| Hub recommender + misconception lifecycle | `recommender_service.py`, `misconceptions.py` |
| Flashcard source grounding: per-card verdict, deck audit, review-time display | `invariants.md` I-34 |
| Flashcard factuality gate + recorded passage (`source_chunk_ids`) | `invariants.md` I-35 |
| Learner-facing metrics carrying sample size, definition and basis | `metrics.md` |
| An existing install carried to the model its host should run: Windows records what it pulled, a Settings card surfaces drift and switches only after the download completes | `model_router.narrowed_defaults()`, `ModelDriftNotice.tsx` |
| Content-type classification, scored against a labelled corpus rather than asserted | `services/content_classifier.py`, `tests/fixtures/content_type_labels.json` |
| Image extraction and vision enrichment, including the vector-figure fallback and its over-extraction guards | `invariants.md` I-38, `services/image_extractor.py` |
| Model footprint measured rather than estimated, three RAM bands, and a registry that refuses a model the host cannot hold | `model_registry.py`, `metrics.md` |
| Interactive work outranks background work for the Ollama slot | `services/llm_admission.py`, `tests/test_background_yields_the_slot_to_a_waiting_question.py` |
| Eval runs carry their own provenance (model, embedder, corpus fingerprint, library state) and a repair/first-pass tier | `evals/run_eval.py` `capture_environment`, `GET /evals/output-stats` |
| Documents carry three facets (form, domain, register) behind one derived profile, written at ingest and readable per document | `types.py` `DocumentProfile`, `workflows/ingestion_nodes/parse.py` `_persist_classification` |
| A citation lands on its passage -- marked, centred and held there -- in prose, transcripts and as an overlay on the PDF page itself | `invariants.md` I-41, `frontend/src/lib/citation/`, `make verify-citation` |
| Engine modes (private, hybrid, cloud), the engine offer, the privacy receipt, and the supported-host policy (0.10.0) | `engine-and-hosts.md` |
| The docked reader panel: faces, per-type citations, docked chat and composer, live markdown, the in-reader practice loop (0.11.0) | `reader-panel.md`, `make verify-dock` |
| Transcripts that spell their terms: the uploader's captions over speech recognition, Whisper primed with the video's metadata, a judged glossary pass, a personal vocabulary and a reader fix that rewrites text, index and vectors | `invariants.md` I-66, `services/transcript_correction.py`, `services/transcript_fix.py` |
| Route-scope authorization: a paired device reaches only routes declaring a scope it holds, user assets served sandboxed (0.19.0) | `invariants.md` I-79, I-80, `install.md`, `backend/tests/test_route_scopes.py` |
| Quiz backend: generated items behind structural and judged gates, adaptive level, scoring into the learner record. Open: the screens, and the people-rated gate (6 in 10 items kept on two runs) before Quiz is on by default | `quiz.md`, `invariants.md` I-84, I-85 |

Notes and the recommender shipped without a surviving contract doc because their behaviour is
adequately described by `architecture.md` plus the code. Their specs were deleted on
2026-08-11 under the rule above.

## Roadmap

**1.0.0 is a major public release, reached through a ladder of minor versions.** Each rung carries
one theme, one exit gate that can come out red, and leaves the app whole if the rung after it never
ships. Patch numbers are release plumbing here — 0.8.0 to 0.8.28 took one day — so the minor is the
planning unit. Rung numbers are ordering, not commitments; several will split once scoped.

**1.0 is a production-grade local-first app on every host, that the user can also run on their own
server and read from their phone.** The ladder runs stability, then cloud readiness, then component
separation, then the mobile client, then Anki and the extras, then languages. Decided 2026-09-27:

| Decision | Consequence |
|---|---|
| Cloud in 1.0 is **self-hosting**: each user runs their own server, with device-token auth and their own API key | A paid hosted multi-tenant version follows 1.0. 0.17.0 builds the seams it needs now, so that work starts with negligible debt |
| Mobile data comes **from the server, with an offline cache**: the phone talks to the user's server or a paired desktop, and keeps a local cache and an outbox for offline writes | Sync through storage the user controls (iCloud, Dropbox) is after 1.0 (Deferred) |
| The mobile client is **Tauri 2 mobile**, reusing the React + Vite frontend | `frontend/src` imports nothing from `@tauri-apps`, so separation (0.19.0) is a refactor rather than a rewrite |
| **Pairing is built now, the capture extension later** | Device auth lands in 0.16.0; the extension moves to 0.21.0 |

**One authentication mechanism, built in 0.16.0, serves your own server, mobile and the capture
extension.** Building it per consumer produces three trust models that disagree.

Feature rungs land on a suite with a live quarantine, so **a rung ships its smoke scripts with its
endpoints (`CLAUDE.md`) and adds nothing to the quarantine**. The quarantine grew once — 22 to 23
markers on 2026-09-18 (`fcfb4e5d`, a `POST /notes` case in `test_S201.py`) — which is why the gates
rung sits ahead of every feature rung.

Every rung also starts with a refactor of what it is about to change ("Code quality to 1.0", below).

The last rung of each phase is a **checkpoint release** (below): the whole product is measured on
one build, not only the rung that just landed. The issues listed against a rung are the ones its
exit gate cannot pass without; tracking rules are in "Bugs to 1.0" below.

| Phase | Rung | Theme | Issues | Exit gate |
|---|---|---|---|---|
| — | 0.10.0 | Smart Hybrid, and the privacy receipt — **shipped** | | Time to first token measured on both arms from a cold install and reported as a pair; a test proves that only the question and its packed passages leave the machine |
| — | 0.11.0 | The docked reader — **shipped** | | A passage captured in the reader resolves back to its locus for page, video and web; no modal opens from the reader |
| — | 0.12.0 | The Brief — **parked** | | None; no rung waits on it |
| I. Every host | 0.13.x | Every host is a first-class host — **0.13.9 released; exit gate open, carried to Checkpoint C: what is left needs hardware we do not have (§7).** **Checkpoint A** | #110, #154; #24, #99, #155 and #156 moved to 0.18.0 | First run completes with no terminal on a Windows and a Linux machine that has never seen Luminary, and each is told the truth about its own accelerator; `make smoke` green on Windows and against the bundled macOS app |
| II. Stability | 0.14.x | Gates you can believe — **0.14.5 released** | #50, #101, #88, #157 | `make ci` and `make smoke` both green, nothing quarantined to keep them so; the code-quality ratchets run in `make ci` |
| | 0.15.0 | Stores that agree, output you can measure. **Checkpoint B** | #65, #63, #97, #158, #159, #161, #185, #186, #187, #188, #189, #191, #204, #205; #100 moved to 0.17.0, #66 to 0.18.0 | A reprocess killed midway leaves no divergence between stores; every ingest path reports a measured fidelity number; no shipped default changes what a user receives without a number behind it; zero open `bug` issues milestoned to Phase I or II |
| III. Cloud readiness | 0.16.0 | Device auth and pairing; the `content_type` retirement; chapter practice — **0.16.2 released; pairing merged (#260); chunking reads the measured form (#223, wire and column open); chapter card quality passed its gate (#305); the Practice panel's cards have not (#330)** | #160, #195, #221, #222, #226, #227, #229; #223 moved to 0.17.0, #162 to 0.18.0 | An unpaired origin or a revoked device is refused, proven by a test that fails when pairing is removed |
| | 0.17.0 | An architecture that can take tenants; snapshot/restore; the re-embed rail — **0.17.0 released 2026-10-28: the library root (#388), snapshot and the resumable re-embed (#390), and per-library preferences with the shared-resource audit (#389) are built; a key per principal is deferred to the hosted work. Carried to 0.17.1: #211, and #231's page-range windows and macOS shell check.** No SQL is left outside `repos/` (79 statements to 0, #337 to #339), and every `DATA_DIR` join goes through `app/storage.py`. Closed with numbers: #100; #307 (topic F1 1.0 on d2l, 21/21 against thinkpython2's PDF bookmarks); #252 (thinkpython2's chapter cards drawn from pp. 1–22: 10 of 14 before, 0 of 14 and 0 of 17 on two fresh runs); #332 and #333 (1,040 misplaced paragraphs across 41 local books, now 0; the Federalist Papers 8 sections to 85); #286 (Usher stored as narrative on 5 of 5 fresh ingests). Open: #211, a `notes_fts` insert refused within milliseconds although `busy_timeout` is 5 s. SQLite refuses at once only when the refused connection already holds a read as it begins to write, and another connection is writing (reproduced on 3.46); which path leaves that read open is unknown, and the busy report now names the connection's preceding statements; #231 passed in the Linux shell, and finishing a chapter's cards now returns the reader to the reading place (#397); page-range windows and the macOS shell are untested | #211, #223, #231, #252, #286, #332, #333, #388, #389, #390 | Every request resolves a principal and a library; a second library is fully isolated in tests; a killed re-embed resumes; a snapshot restores |
| | 0.18.0 | Your own server; sources become connectors; plus what Checkpoints A and B left open: the hardware session and the Practice panel's cards (§7). **#155 and #156 closed on AWS (2026-10-21).** **Checkpoint C. 0.18.0 released 2026-11-18:** the server refuses tokenless requests beyond loopback (#511, run in a container reached by LAN address); the core ships no connector, YouTube installs from the catalogue, and older documents open, cite and re-import (bundled app); a template-built connector passes the conformance kit. **0.18.1 released 2026-11-19:** a refusing provider is retried, named, and shown on the document (#514); stated heading levels survive part marks (#516); Spaces. **0.18.2 released 2026-11-21:** Quiet background work runs one unattended call at a time (#527, I-78); a keychain prompt no longer freezes the backend (#525); the reader's notices clear the text-size button (#526). **Carried:** the CPU-only server with a paid key (no paid key was available; #514's fix was tested on Gemini's recorded refusals); #330 to 0.19.0 (two rated runs at 38% and 42% kept and correct); #211 and #476 (20-run soak on 0.18.1: 17 passed, 3 lost a worker; the test timeout is ruled out); #438's PyPI publish, waiting on the trusted publisher. What each release did not exercise is listed in its CHANGELOG section | #24, #99, #155, #156, #162, #211, #231, #330, #334, #348, #354, #355, #356, #357, #358, #378, #382, #430, #431–#438, #465, #467 | A container reachable beyond loopback refuses every request without a device token; a CPU-only server builds an enriched library with a key; the core ships no connector, the YouTube connector installs from the catalogue and ingests a link, and documents imported before keep opening, citing and re-importing; a connector built from the template outside this repo passes the conformance kit; zero open `bug` issues milestoned to Phase I, II or III |
| IV. Separation | 0.19.0 | Components separated for mobile; beside it, the Ask track (§9) and the connector contract (§8). **Merged:** a paired device reaches only the routes that declare its scope, existing tokens narrowed on upgrade (#532, I-79, I-80); every request and API URL goes through one transport (#447); a learning card graduates on Good (#533); an Ask answer survives leaving the document (#539). **0.19.0 released 2026-11-24:** the change feed (#450), idempotent writes and note revisions (#451), revalidated sections (#452), the schedule log (#453), the phone's shell built for Android in CI (#448, #449), the Rust licence check (#534), connector protocol 2 and SDK 0.2 with both connector repos on it (#541–#543). **Carried:** #211 and #476 (a Windows CI worker crash, no user-facing symptom), #438's PyPI publish, #330 to 0.20.0 | #447–#453, #532–#534, #539, #541–#543 | An Android debug build of the mobile shell succeeds in CI, and the mobile entry passes tsc and vitest under the api/domain/ui boundary rules; the backend change feed passes a contract test; no raw `fetch(` outside `apiClient`; no shipped Rust crate outside the licence policy; a connector is written, run and validated against protocol 2 without a backend checkout |
| V. Mobile | 0.20.0 | Study and what it generates, on the design system. **0.20.0 released 2026-12-04:** due counts reviews only, and unseen cards join by a daily budget (#566, I-83); the quiz backend, behind Cloud mode (#572, I-84, I-85); chapter cards pass the factuality judge, and a teach-back pass must credit something the learner said (#575); the Study landing, shelves and chapter map (#576); the token layer, its ratchet and the primitives (#568–#570, I-86); every main surface on the tokens, and a narrow window keeps only what a phone-width screen needs (#577–#606). **Moved after mobile phase 1 (decided 2026-12-04):** the Ask track (#322, #440–#443), #66, #330, and the styling lint rule; the ratchet keeps new styling debt out until then | #566, #568–#606 | Met: due counts reviews only; every surface on the tokens, guarded by the ratchet and the contrast test |
| | 0.21.0, 0.22.x, 0.23.0, 0.24.1 | **Mobile phase 1, one step per release.** The phone is a thin client: it runs no model, and ingest, Ask and generation stay on the desktop or server. 0.21.0: the transport (#535). **0.21.0 released 2026-12-17:** plain HTTP beyond loopback refused (#609, I-87); the compose stack on a tailnet through a Tailscale sidecar (#611); signed media links (#613, I-89); the desktop's "Reach from your phone" setting, Tailscale readiness and QR pairing (#615, #623); the phone pairs by QR and keeps its token in the keychain (#616); `make dev` answers the phone under `/api` (#624); phone test builds in CI (#619, #620); dependencies with advisories updated (#625). Paired on a Moto G over a real tailnet. **Not yet run:** a real iPhone. **0.22.1 released 2026-12-20:** the phone reads documents it has opened, images included, with no connection (#618, #650); not yet run on a real device. **0.22.2 released 2026-12-26:** notes on the phone, written, read, edited and deleted offline, reaching the server once each (#455, #653, #654, #655); a long document's contents and last place (#656); the note editor, the reader's type and page, and web links reworked after an iPhone zoomed into the editor (#668); the note bar and checklist made to work on an iPhone (#672). **0.22.3 released 2026-12-26:** the Mac app's pairing QR code (Tailscale's Mac app answered only a terminal) and a cancellable scanner (#673, #674). **0.22.4 released 2026-12-26:** notes render as they are written, at the reader's text size and page (#679); a pairing code leads to the app that showed it, and `make luminary TAILSCALE=1` serves the web app beside the Mac app (#678). **0.22.5 released 2026-12-27:** a numbered checklist item draws a box (#682), and installer builds retry a refused download (#681). **0.22.6 released 2026-12-27:** a note's images and a document's figures on the phone, offline too, the desktop reader's every figure and none twice, and a long note rendered past its first 3 KB (#684). **0.22.7 released 2026-12-28:** the phone's library as covers with Recently opened and Favorites, a favorite set from the phone (#686), a book's index kept out of Ask (#442, #688), general knowledge set apart from an answer's sources (#443's structural half, #689), and converted math typeset (#687). **0.22.8 released 2026-12-28:** Practice-panel cards written from a passage's ideas, as chapter cards are, and an answer that restates its question refused (#330, #692); a suggested question offered only when Ask's retrieval answers it (#66, #694); the Windows job records who ends a worker (#476, #693). **0.23.0 released 2026-12-30:** card review on the phone, offline, merged through the review log (#458, #709), one shelf at a time with shelves hidden on the phone (#712); a document's Contents and text size work wherever the reader is (#703), and a long document's pages load several times faster (#711). **0.24.1 released 2027-01-02:** the phone keeps what it saved through an update, a re-pair or another Luminary at its address, and only a revoke deletes (I-93); favorites and Recently opened are saved without being opened, another space's copies are held for the phone's return, a sync batches its reads a hundred ids to a request, and the web app and the phone read one database under `TAILSCALE=1` and without it (#740). **Open:** the real-device pass (#657): on an iPhone, sync both ways, documents and links worked; the #679 editor, the #672 bar, the #674 scanner, #684's images and 0.24.1's rows 52 to 61 of `phone-testing.md` are not yet tested on a phone, Android not since #662, and Checkpoint D is not measured. The draft inbox for dictated notes moved to #173 (decided 2026-12-22). **Checkpoint D** | #454, #455, #535, #653–#657, #668, #672–#674, #678, #679, #684 | A phone reaches its paired desktop beyond loopback and plain HTTP is refused; a phone reads cached documents and writes notes offline; the notes reach the server on reconnect with none lost or duplicated; the cache size, a long document's first render and a large library's first sync are measured on a mid-range phone |
| | After 0.22.2 | The Ask track and card quality moved from 0.20.0; topic notes and the draft inbox | #66, #173, #322, #330, #440–#443 | 0.20.0's open gates: follow-up retrieval moves on two documents with numbers before and after, and no suggested question gets a general-knowledge answer; Practice-panel cards pass the card-quality gate; no UI colour, size or radius outside the token layer, held by a lint rule. Topic notes: a merge that leaves a source note out of every section is refused, a summary claim no source note supports is flagged, and undoing a merge restores every original |
| VI. Extras | After mobile phase 1 | Card review on mobile; the capture extension and the watch folder; Anki import and the MCP server, back from 1.1.0 (decided 2026-12-26); Supernote notebooks from a synced folder, last (Plan to 1.0.0) | #349, #367, #456, #457, #458, #459, #544–#548 | An offline review on the phone merges without overwriting FSRS state; three source types round-trip from the browser to a readable document; an imported Anki card keeps its schedule and never counts as grounded until it is bound to a passage; the MCP server answers only over the collections the user picked and has no write tool; a notebook edited on the device updates the same document, a note the user edited is never overwritten by a re-sync, and text Luminary did not take from the source is shown marked |
| VII. Pedagogy measured | 0.22.0 | **Decided 2026-12-17. 0.22.0 released 2026-12-19, ahead of #454 and #455:** retention at delay with a random on/off arm (#632), the chapter pretest (#634, I-91), attempt-first Ask (#636), the free-recall quiz (#637, I-92). **Open gate:** no feature's retention effect is reported yet; it needs a day's delay and 30 cards per arm. The learner's delayed, unassisted retention becomes the evidence for every study feature; then a chapter pretest, attempt-first Ask and free-recall quiz items, each judged by it (§11, `pedagogy-plan.md`). Multiple-choice quizzes stay Cloud-only. **Next on this rung: the Bloom's ladder (§11, decided 2026-12-26)** | #627, #628, #629, #630 | An A/A split reads no difference and a planted difference is detected; a pretest answer changes no schedule; citations and grounding identical with attempt-first on and off; a free-recall answer that pastes the passage is refused. Each feature's retention effect reported with its sample size, and a no-go allowed. The ladder: every card carries a level derived from its activity type; a section's next level opens only after the level below is retained at delay; its effect is read by a delayed transfer check against a no-ladder arm, a no-go allowed |
| VIII. Models measured | 0.24.0 | **Moved from 0.23.0 (decided 2026-12-29).** 0.23.0 measured figures (#124: qwen3.5:4b stays) and languages (#444: French loses 12.5 points of HR@5, so a multilingual embedder is measured). **0.24.0 released 2026-12-31:** the reranker is decided (#446): bge-reranker-v2-m3 ships as a choice and MiniLM-L-12 stays the default, because on the app's own search it raised HR@5 on 9 of 12 eval sets and lowered none, at 2 to 3 s a search against 0.2 s; I-73's threshold is set per model (#731). The embedder is a setting, and a vector table of another width is refused (#733). English stemming is a no-go: Porter left HR@5 unchanged on all three English books. The default search reads the same on 0.23.0 and 0.24.0 on all 12 sets. **Carried to January 2027:** #445's decision on bge-m3, by `make eval` before and after on a re-embedded copy of the eval library (§12). Languages, the embedder, the reranker and figures, decided from measurements (§12) — **conditional** | #377, #445, #446 | Non-English degradation measured on the current stack first; every swap decided from its own numbers on two runs that agree, and a no-go is allowed and moves it to 1.1; at most one re-embed, through 0.17.0's rail. Met for the reranker; open for the embedder |
| | 1.0.0-rc → 1.0.0 | The release. **Checkpoint E** | | Zero open `bug` issues; every rung's exit gate green together, on one build; the code-quality targets met |
| After 1.0 | 1.1.0 | Candidates. One moves onto a 0.x rung only by displacing planned work of equal size | #25, #103, #121, #137, #300, #314, #411, #460 | Each candidate's own done-when |

**1.0.0 itself carries no new features.** Work not on a rung above is 1.1, not 1.0.

**1.0.0 targets March 2027 (decided 2026-11-03).** 1.1 work moves onto a 0.x rung when it fits
before then. The source-connector track and #348 moved to 0.18.0, so the architecture is open to
contributors well before the release. The MCP server (#349) and Anki import (#456) went to 1.1.0
on 2026-12-17 for the pedagogy rung and came back on 2026-12-26 (Plan to 1.0.0).

### Plan to 1.0.0

**1.0 carries the hard work users feel, in the order they gain from it; being hard moves nothing
to 1.1 (decided 2026-12-26).** The order follows the learning loop: get material in, read and ask,
practise, review anywhere, remember. Work bounded by calendar time rather than effort starts
first: retention data accrues only with use, a device pass needs the devices, and a migration or a
re-embed cannot be taken back once users have run it (`releasing.md`).

Each batch is planned to about three quarters of its capacity; the quarter left open takes what is
filed meanwhile. The order is re-checked at every tag.

**Re-checked at 0.24.0 (2026-12-31).** The order below stands. January's first batch takes, in
this order:

1. #445's embedder decision, first because it is the only re-embed before 1.0, and a re-embed
   cannot be taken back once users have run it. Rail and setting are built (#733).
2. The open quarter: #736 (Frankenstein under its retrieval floor), #737 (eval provenance, and the
   `code` golden that cannot run), #738 (console 404s on opening a document), #725 and #726.
3. Dependency advisories (#670): orjson, bleach and Pillow have no fixed release yet; transformers'
   fix needs 5.25, which touches every encoder and so needs `make eval` before and after; KaTeX's
   needs 0.18, which mermaid and rehype-katex do not yet accept.

A full review of every surface at 1280 and 390 px, light and dark, found what a learner meets
first and fixed it in 0.24.0 (its Fixed section). It also confirmed what holds: an answer's
citation opens the cited passage in the reader, and a chapter's held cards are released by
practising it and scheduled by review.

**Settled first, because everything after builds on it.**

| Order | What | Why first |
|---|---|---|
| 1 | One card-and-review model for #458, #456 and the Bloom's ladder (§11): a card's level from its activity type; a review that records its device, so offline reviews merge; an imported card's FSRS state and grounding (I-34, I-35) | Designed apart, these are three migrations, and every migration is one-way |
| 2 | #211 found and fixed | Filed as a CI failure, but SQLite refuses at once only when a connection holds a read as it begins to write, which is the app's own connection handling. The phone's reviews, the extension and the MCP server each add a concurrent client |
| 3 | #666 and #670 | Dates set outside Luminary: the iOS 27 SDK before April 2027, and the open dependency advisories |
| 4 | #657 (Checkpoint D) | Never cut; what is left is a device pass and three measurements |
| 5 | Daily study on the maintainer's library | 0.22.0's gate needs a day's delay and 30 cards per arm, and on 2026-12-26 the library held 47 review events. Every pedagogy claim, the ladder's included, waits on this |

**Then by what users gain.**

| Priority | Work | Issues | What the user gets |
|---|---|---|---|
| 1 | Answers that can be trusted: the Ask track (§9), then Practice-panel cards | #440, #441, #322, #442, #443, #66; #330 | Follow-ups that retrieve the right passage, no citation to an index page, general knowledge labelled. Ask is where Luminary is judged, and these are 0.20.0 bugs |
| 2 | Review on the phone, offline | #458 | The daily habit a phone is for; reading and notes already work offline |
| 3 | Getting material in | #457, #367, #459, #456 | One click from the browser, a watched folder, and an Anki deck carried over with its schedule |
| 4 | Deeper learning | the Bloom's ladder (§11), #173 | Practice that climbs from recall to application within a section; short notes merged into one |
| 5 | Reach | #444, then #445; #349 | Non-English retrieval decided from numbers, with at most one re-embed; agents read the library, read-only |
| 6 | Supernote | #544–#548 | Notebooks from the device's synced folder |

**The critical path** is the card-and-review model → #458 → #456 and the ladder's levels. The Ask
track runs beside it: it changes retrieval and the answer prompts, which the card work does not.
Work off the path runs beside it, never ahead of it.

**Room for new issues.**

- A new `bug` is triaged when filed to the current rung or the next ("Bugs to 1.0"), and it takes
  the iteration's open quarter first.
- A new feature goes to the 1.1.0 candidates. It moves onto a 0.x rung only by displacing planned
  work of equal size, decided by the maintainer at an iteration boundary, never mid-iteration.
- **The contributor lane** is the issues labelled `good first issue` or `help wanted`: #24, #99,
  #103, #314, #334, #355, #382, and #460 once #438 lands. None is on the critical path, so a
  contributor PR never holds a tag. A connector built on the published contract (#438, protocol 2
  from #541) needs no slot at all.
- **Moved onto a rung by displacement (decided 2026-11-23).** The watch folder #459 moved from 1.1.0
  to 0.21.0 as the folder source the Supernote connector needs.
- Work in progress: one batch per lane at a time, and one heavy job (an eval or a full ingest) on
  the host at a time.

**If the plan slips, cut in this order, each to 1.1.0.**

1. 0.24.0's swaps (#446, #445). Each allows a no-go, so a cut one is recorded as a no-go;
   #444 is measured either way.
2. Supernote: page transcription (#547), then the notes mapping (#546), then #544, #545 and #548.
3. Topic notes (#173).
4. The MCP server (#349).
5. The ladder's Analyze level. Remember to Apply stays.

**Never cut:** a checkpoint, a `bug`, mobile reading and note capture (which is what 1.0 is),
review on the phone (#458), the card-and-review migration, and #666.

### Checkpoint releases

A rung release proves its own exit gate. A checkpoint also proves that nothing already shipped
broke on the way, which no single rung is responsible for. It is the phase's last minor release
(`releasing.md`), tagged only after all of the following pass on the build being tagged:

| Layer | What must be green |
|---|---|
| Suite | `make ci` locally and on GitHub; `windows-host-policy` and `desktop-shell-windows` in `ci.yml` |
| Contract | `make smoke` against the bundled app on macOS and on Windows |
| Retrieval and generation | `make eval-all`, plus `make eval-notes`, `make eval-summary` and `make eval-flashcards`, each compared with the previous checkpoint's rows in `scores_history.jsonl` on the same corpus fingerprint (a different fingerprint is not a comparison) |
| Reader | `make verify-dock` and `make verify-citation` |
| Latency | `make measure-ttft`, both arms, reported as a pair |
| Installers | `desktop-installers.yml` green for Windows and Linux; the DMG built and launched on a cleared data directory (`releasing.md`, "Before tagging") |
| Upgrade | A library last opened by the previous checkpoint opens on this build. Migrations are one-way (`releasing.md`), so this is the only point where a broken upgrade can still be caught before users run it |
| Manual | On a machine that has never seen Luminary, per platform: install with no terminal, first run, ingest one PDF, EPUB, audio file, YouTube link and web page, ask a question and follow a citation, run a practice session, write a linked note, quit and relaunch |

A gate that could not run is a failure, not a skip (`eval-integrity`). The checkpoint's release
notes name what was not exercised, such as a GPU vendor or an OS version nobody had.

Startup only ever runs `upgrade head`, so a newer library cannot be opened by an older build
(`releasing.md`). Every migration is a one-way door, which is why what remains of the document-model
work and the re-embed rail both stay inside 0.x.

### 1. The Brief — 0.12.0, parked

A per-document thesis and claims, each quoting its passage. **Parked: no rung waits on it and no work
is scheduled before 1.0.** The thesis and claims are built and unmerged on `feat/the-brief`; that
branch's copy of this section carries the support measurements and what was open.

If it is picked up, two constraints still hold. A claim that copies its quote passes any judge, so
support is only quotable beside a near-copy rate. The suggested questions are #66:
`SuggestionService.get_grounding_passages` prefers `SectionSummaryModel.content`, so each question
must be generated from chunk text and validated by retrieval before it ships.

### 2. Every host is a first-class host — 0.13.x

A public 1.0 that runs on one operating system is a beta with a version number. The macOS bundle is
signed and notarized; Windows is #24 and Linux has no bundle at all. This rung is what makes the
support policy shipped in 0.11.2 true on the two platforms it cannot currently see.

**The policy now runs on the platform it got wrong, narrowly.** The probe branches per platform —
Windows reads the driver libraries Ollama loads, everywhere else keeps the device-node check — held
by platform-pinned tests, five of which redden when the Windows branch is removed, plus one that
calls the real probe on whatever host is running it and asserts no verdict. `windows-host-policy`
in `ci.yml` runs `uv sync --frozen`, an import of `app.main`, and those tests on `windows-latest`.
`--frozen` deliberately: a lock that does not resolve on Windows is the defect the job exists to
surface, and `install.ps1` runs the same step on every Windows install. **It runs green**: the lock
resolves on Windows, `app.main` imports, and the policy answers there.

**What the job does not claim is the rung.** It proves the dependency step resolves, the app
imports, and the policy answers. `make ci` and `make smoke` green on Windows are this rung's exit
gate, and widening the job to them is where the rest of the Windows work will show up — path
handling, the graph import's Kuzu lock on an upgraded library, and whatever the suite assumes about `/`.

Keep one probe with a branch per platform. A second copy of the policy would eventually disagree
with this one, and the copy a user meets is the one that has to be right.

**What the Linux install costs is now measured, and the image is not.** Torch comes from the PyTorch
CPU index on Linux and Windows, which took the linux-x86_64 footprint from 4118.0 MB to 188.9 MB by
retiring fifteen `nvidia-*-cu12` wheels and triton that nothing reached — both model call sites pass
`device="cpu"` and no `cuda` or `mps` reference exists in `backend/app`. **The README's 3.4 GB image
figure is now stale and unremeasured**; rebuild and quote the new one here. Windows gained nothing
from the move (113.8 -> 113.7 MB) and macOS is untouched, so the saving is Linux's alone.

**Stopping the backend no longer needs a signal.** The shell POSTs `/setup/shutdown` with a
per-launch secret and signals only what does not answer, so `lifespan`'s drain runs on a host that
has no SIGTERM. It runs on macOS too, because a path taken only where nobody can test it is a path
nobody tests. What accepts is deliberately not also signalled: a second SIGTERM while uvicorn is
unwinding sets its `force_exit` and abandons the drain.

**A process tree is a Job Object on Windows, and the shell now kills one either way.** Windows has
no process group a GUI binary can reach: console control events need a console shared with the
target, and the shell is `windows_subsystem = "windows"`. Each child gets its own job with
`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, so Python, Ollama and the model runners die when the last
handle closes — including on a crash or a force-quit, the case no shutdown hook covers. The polite
request above is the normal path; the job is the net under it. There is no polite signal there, so
`request_stop` terminates rather than waiting out a grace period that could only end in the same
call, which is why the backend must be asked over HTTP first.

**The platform half is its own crate, `src-tauri/host`, because the shell cannot be compiled for
Windows here.** `tauri-build` needs a resource compiler macOS does not have, so a `#[cfg(windows)]`
block inside `luminary-desktop` is invisible to every developer machine. `luminary-host` has no
Tauri dependency, and `cargo clippy --target x86_64-pc-windows-msvc -p luminary-host` runs anywhere
— it is part of `make desktop-test`. Keep it that way: a Windows branch only CI can see is a branch
nobody reads before pushing.

**`desktop-shell-windows` executes the mechanism, it does not merely compile it, and it has now
run green.** The job runs `cargo test --workspace` on `windows-latest`, and `host/tests/tree.rs`
spawns a child that spawns a grandchild and asserts the grandchild dies with the tree — the defect
the job object exists to prevent, and one `cargo check` could never see. The same tests run on
macOS against process groups. The job shipped in the same commit as the code that makes it pass,
and its first three runs found real defects rather than passing by luck: a `RunEvent` variant that
does not exist off macOS, a test that could only pass on one platform, and a race in the test
harness itself — it read the grandchild's pid, which blocks until the leader has spawned it,
*before* calling `adopt`, so on Windows the grandchild was provably born before it could have
joined the job. `covers_descendants()` was true throughout; the job was never the problem.

**The rest of the platform seams moved with it.** `stage.rs` and `total_memory_gb` had `statvfs` and
`sysctlbyname` hardcoded; `main.rs` read a signal number through `ExitStatusExt`. `base_env` cleared
the environment and added back `HOME` — on Windows CPython does not start without `SystemRoot`, and
`PATH` is `;`-separated. The log had no directory at all there (`%LOCALAPPDATA%\Luminary\Logs`
now), and `report.rs` scrubbed only `HOME`, so every Windows bug report would have carried
`C:\Users\<their name>` in every path unredacted.

**The Windows setup packs and installs silently; the `.deb` installs and opens; the AppImage still does not build.**
`desktop-installers.yml` stages a Windows and a Linux tree through `scripts/desktop/`, builds a
per-user NSIS `-setup.exe`, an AppImage and a `.deb`, installs each and waits for the shell's `ready`
line (`verify_installed.sh`). Decided: NSIS over `.msi` (no admin prompt; `.msi` only if managed
deployment is asked for), unsigned for now (SmartScreen warns). **The Windows stage was 2.28 GB and
makensis fails past ~2 GB**, so this rung carries `lighter-install-plan.md`. CUDA has since left the
installer: it was 629 MB of that stage, Vulkan already serves every GPU vendor, and NVIDIA owners
fetch the faster runner from `/setup/components` afterwards. That required moving the engine to
`DATA_DIR` first -- Ollama resolves its runners from its own executable path with no environment
override, so a downloaded runner has nowhere else to land. The encoder port to ONNX Runtime is now
conditional on x86 numbers that do not exist yet; it is headroom, not the unblock.

**Run `35059810356` is the first that put it through `desktop-installers.yml`, and the ceiling is
cleared.** The Windows stage measured 1610 MB against the 1900 MB budget in `scripts/desktop/lib.sh`,
makensis packed a 298.6 MB `-setup.exe`, and `/S` installed it; the staged engine served
`/api/generate` with `libdirs=ollama`, so runner discovery follows the stage. The `.deb` (653.6 MB)
installed and opened. Two things came back red and neither is the design: linuxdeploy refuses
pillow's vendored `libfreetype`, whose `libpng16-*.so` is reachable only through the RPATH auditwheel
records on the extension module and not on the library itself, and the Windows `Open the installed
app` step died inside its own `find` before it could launch anything, printing nothing. **Both are
fixed and confirmed on run `35080491067`**: Windows (all 17 steps, including "Open the installed
app") and Linux (all 19, including building and opening the AppImage) are both green, and the
Linux job's new shipped-library resolution check reported a real, non-zero edge count (23
libraries, 33 shipped dependencies, all resolving) rather than a check with nothing to fail.
`host_support.py` now splits `has_nvidia_accelerator()` from `_has_amd_accelerator()` --
`_WINDOWS_DRIVER_DLLS` used to hold both vendors' DLLs and `/dev/kfd` is AMD's, not NVIDIA's -- and
`components.catalogue()` calls the NVIDIA-only probe before offering the CUDA runner, so an AMD or
CPU-only host with a staged engine source never sees a download it cannot use. The GPU paths ran on
a real T4 (AWS g4dn.xlarge, Ubuntu 22.04, the run `35080491067` `.deb`, driver 595-open): Vulkan
served out of the box, `cuda_runner` was offered and installed, CUDA took over with 25/25 layers
offloaded, and a first run with the network blocked reached ready on CUDA. Measured on
`qwen2.5:0.5b` only, over HTTP and the log, never through the UI. The first CUDA generation took
~85s against 0.5s warm, and how that splits between model load and runner start is unmeasured; a
first run that looks hung for a minute and a half is a UX defect if it holds on a real model.

**A real Windows first run found two defects CI passed, both fixed.** On an AWS g4dn.xlarge
(Windows Server 2022, 16 GiB, run `35569901354` installer), the silent `/S` install put 38,269 files
into `%LOCALAPPDATA%\Luminary` in under three minutes, bootstrapped WebView2, and reached `ready` 14s
after launch. Then the UI failed every request and every ingest failed:

- Git Bash rewrites a `/`-leading environment value on its way to a native exe, so the SPA was built
  with `C:/Program Files/Git/api` as its API base. `stage_payload.sh` excludes `VITE_API_BASE` from
  the conversion and fails the build if a drive-letter base is baked in (`977d5397`).
- `base_env` cleared `USERNAME`; `getpass.getuser()` has no fallback on Windows and torch calls it
  while importing `torch._dynamo`, so every embed failed and each retry died on "Artifact of
  type=precompile already registered" (`0313221f`).

Both are verified in the installed app: welcome screen, embedding warmup, a `.txt` ingested and found
by search. **`verify_installed.sh` waits only for the shell's `ready` line, which is why neither was
caught**; it should reach the API through the SPA's base and ingest one document.

The same run closed or narrowed the rest:

- **#139 verified on Windows**: 16,864,800,768 bytes of RAM, `host-support` answers `supported`.
  Not re-run on the 16 GiB Linux box that reported it.
- **#24 on Windows**: done except a long username. The deepest installed path is 200 characters
  under `Administrator`, so a 20-character name reaches 207 of 260; computed, not installed.
  Force-killing the shell took Ollama and the backend with it, so the Job Object holds on a real
  install. Linux hardware not run.
- **#99 on Windows**: `render_page` works through WebView2 (vercel.com/blog 22.6s, a Wikipedia
  article 4.0s, both returning the rendered document). Neither page needed script to show its
  content, so the case the feature exists for is not yet demonstrated. WebKitGTK not run.
- **The T4 was unusable to the app.** The data-center driver runs in TCC mode, which Vulkan cannot
  see, and `nvidia-smi -dm 0` is not supported there; Ollama reported 0 B VRAM and ran on the CPU.
  A consumer GeForce card in WDDM mode is the test Windows GPU support still needs.

**`make smoke` on Windows is not green, and the gate as written cannot run.** The bundled app is
public mode on an ephemeral port and every smoke script hardcodes `localhost:7820` in full mode, so
the run used a from-source full-mode backend against the app's own Ollama. On a rerun of the first
pass's failures, what still fails is the host, not the app:

| Class | Scripts | Cause |
|---|---|---|
| CPU-only LLM | S62, S63, S77 | TTFT 351s, 625s per answer |
| `/search` timeouts | S212 | see below |

The harness failures from that run are fixed. Thirteen scripts ran `npx`/`tsc`/`vitest`, which a
machine with only the installed app does not have; `make ci` already builds, type-checks and tests
the frontend, so smoke no longer does, and `check_smoke_paths.py` rejects a script that runs the
frontend toolchain. S121 uploads a real empty file rather than `/dev/null`, and S245 no longer uses
`mktemp -t`. **S212's numbers are not retrieval
measurements.** `run_eval.search_chunks` turns a failed request into an empty list, which scores as a
miss: `book_alice` read HR@5 0.0000 with the backend busy, and passed once it was idle, while
`book_time_machine` then read 0.35 with 22 of 40 searches past the 30s timeout. Why some searches exceed 30s on a 4-vCPU host is unmeasured.

The harness side is fixed: every script reads `LUMINARY_BASE_URL`, skips a full-only surface on a
public server, and writes temp files under `SMOKE_TMP` (`scripts/smoke/lib.sh`, enforced by
`check_smoke_paths.py`); a failed eval search now fails the run (I-32). On macOS, full mode, with
`SMOKE_OFFLINE=1` and the backend holding no non-local connection (I-57, I-18), 170 of 177 passed
and none failed on `d1520e5a` once #140, #141 and #142 were fixed. A skip now exits as a skip:
seventeen scripts had printed SKIP and counted as passes. Of the seven skips, S122 needs the
network, and S110-S112 and S132-S134 find no document because they run before any script ingests
one, so they exercise nothing on a fresh library. A script with no verdict after 30 minutes is
killed and failed, and a silent `set -e` exit names its command.

**`verify_installed.sh` ingests a document through each installed build, and has run green.** Run
`35654900886`: the AppImage and the `.deb` each ingested and found the document by vector search in
4s and 3s, the Windows setup in 8s.

What remains open:

- `make smoke` green on Windows against the bundled app.
- #24 and #99 on Linux hardware; #24 under a 20-character Windows username.

**A Kuzu lock cannot go stale is a POSIX statement.** `flock` is advisory and released by the kernel
when the holder dies, which is why this repo forbids a lockfile or any lock-clearing logic. Windows
locks are mandatory and a handle can outlive an abrupt termination, so the same relaunch raises
`PermissionError: [WinError 32]`. The graph moved into SQLite in 0.15.0 (below). Only the one-time
import still opens `graph.kuzu`, read-only, and it defers to the next launch while the lock is held (I-24).

**On a host that cannot run a local model, the chosen mode decides what runs, and the app says so.**
Local, Hybrid and Cloud are one stored setting, asked once at first launch for every install path and
changed in Settings; both render `lib/engineModes.ts`, and nothing switches the mode on the user's
behalf. Hybrid keeps enrichment local, so on such a host it does not run: `llm_routing.refusal` is
asked before background work, the enrichment worker records the job skipped rather than failed or
empty, ingest skips summaries and tags, and the routing table and host banner name what is not run.
Cloud mode is the opt-in that runs enrichment with the user's key and sends document sections to the
provider; a mode change that lifts the refusal re-queues skipped jobs and repairs missing summaries.
Not repaired by a switch: tags (the "retag all" action does it) and the domain and register
classification written at ingest. Guarded by `tests/test_engine_mode_on_unsupported_host.py`.

**What does not move on any platform.** Indexing, retrieval, transcription, entity extraction and the
learner record stay local in every mode and are reported as such by `llm_routing.routing_report`. A
hosted embedder is a full re-embed behind I-9, not a setting, and routing extraction or reranking to a
provider would put document text rather than a question on the wire.

**Still open in Phase I.** 0.13.0 shipped with the Linux T4 first run, `make ci`, `verify-dock`
and `verify-citation` green. Not yet run:

- A first run of the installer on a real Windows machine past what CI does (install, ingest,
  search in `desktop-installers.yml`), and `make smoke` there.
- `make smoke` against the bundled macOS app, and the DMG on a cleared data directory.

Defects that were written here have moved to the tracker. #154, #155, #156, #158, #159 and #160 are closed;
YouTube verification (#162) is on 0.18.0. Three instrument defects listed here were fixed
on `master` before the move: `eval-ingest` re-resolves a document by filename (#143), atomicity is
structural (`is_atomic`), and a judge verdict outside its enum is excluded rather than crashing
the run.

**0.13.2: one-command installs on Windows and Linux** (on `feat/windows-linux-release`). The aim
for 1.0 is reach: any recent Windows or Linux machine either runs well or is told before the
download that it cannot, as an Intel Mac is today, and pointed at a cloud key or the hosted version.

| Item | Status |
|---|---|
| `get-luminary.sh` / `.ps1` install the latest release in one command | built, CI installs through them |
| SIGTERM drains the process tree on Linux and macOS; an AppImage without FUSE ends with its runtime | built |
| Off Apple Silicon the default text model is `qwen3.5:4b` whatever the host holds; other models are the user's pick in Settings | built |
| The one-command installers refuse before downloading where `host_support.local_inference_support` would, with its message, and offer to continue for reading, search and notes (`LUMINARY_INSTALL_ANYWAY=1` without asking); `test_get_luminary_script.py` fails if they disagree | built |
| A release job attaches the Windows setup, `.deb`, AppImage and their `.sha256` files; README carries the one-liners | built: `desktop-installers.yml` `publish` attached all four to the `v0.13.2` prerelease; the README leads with the one-liners, which resolve the latest release; merged to `master` in 0.13.8 |
| Uninstall deletes only files Luminary wrote; the library, models and anything unrecognised are listed with the command to delete them | built, CI uninstalls on Windows and Linux with a planted foreign file |
| An installed Ollama is reported, and its models the app knows are reused after a digest check, never written to | built: the Windows installer job and `test_get_luminary_script.py` reuse a planted model; not run against a real Ollama install |
| One timing script over the installed app: doc ingest, web-article ingest, Ask idle and while a later doc ingests, flashcards, teach-back, store sizes, on `qwen3.5:4b`; its baseline is the M3 Pro | built: `scripts/time_flows.py`; M3 Pro baseline below |
| Hard limits checked before any cloud run: installer size budget, path length, driver mode | checked, below |

**Cloud runs are on hold at the user's cap.** ~US$15 was spent on the 0.13.x AWS runs without a
usable number; the ceiling is US$20, so the two-box `g6.2xlarge` plan (which needed a 16-vCPU
increase) is off, and the pending increase is left unused. Real-hardware Windows validation comes
from a friend's machine running the rc prerelease. If a controlled GPU timing is still wanted
inside the cap, one `g6.xlarge` (4 vCPU, single L4) fits the existing 4-vCPU quota with no
increase, Windows only, terminated the same session; it is not launched without the user asking.
An L4 is the laptop class these hosts are (Ada, ~300GB/s against a laptop's 192-256), but its 4
vCPUs make CPU-bound ingest read slow, and `g4dn`'s T4 ran Windows on the CPU.

**Parity bar: every timing within 1.5x of the M3 Pro** (`time_flows.py compare` exits 2 past it).
It also refuses a report whose per-core load reached 4.0 during timing: past that the number is
the machine, not the app, and must be rerun on a quiet host.

**Hard limits for the release and the cloud runs** (0.13.1 installer run `35927916664`, the
`personal` account in `ap-southeast-2`):

| Limit | Ceiling | Measured |
|---|---|---|
| NSIS pack size | ~2048MB; `verify_stage.sh` fails at 1900MB | Windows stage 1616MB |
| Windows MAX_PATH | 260, less ~60 for the install root; `verify_stage.sh` fails past 190 | longest 165 (Linux 154) |
| GitHub release asset | 2GiB per file | largest 667MB (`.deb`); AppImage 619MB, setup 301MB |
| On-demand G-instance vCPU quota | 4 | a 16-vCPU increase was requested 2026-09-24 but is not pursued (cost cap); within 4 vCPUs a single `g6.xlarge` (one L4) is the only GPU box |
| Root volume | Ubuntu AMI 8GB, Windows 30GB by default | the app needs ~9GB beyond the OS and driver (install 2.1GB, CUDA 0.6GB, `qwen3.5:4b` 3.4GB, encoders 1.5GB, installer 0.7GB): launch Linux with 40GB, Windows with 60GB |
| GPU in WDDM on Windows | AWS's GRID driver (596.86 for Server 2022) | with the stock driver the 0.13.0 `g4dn` Windows box ran on the CPU; GRID on the L4 not yet tried, ten-minute cut-off above |

**M3 Pro baseline** (36GB, `qwen3.5:4b` pinned in Settings, `scripts/time_flows.py` driven by
`scripts/time_flows.plan.json`: a book `.txt`, a `.pdf`, and a Wikipedia URL, each into its own
fresh empty library; two runs). Load stayed under 0.5/core in both runs, well under the `compare`
refuse guard (4.0/core).

| Flow | Doc | Run 1 | Run 2 |
|---|---|---|---|
| Upload to ingest `complete` | book (`.txt`) | 96.9s | 100.0s |
| | book (`.pdf`) | 108.3s | 99.2s |
| | web article | 90.9s | 82.2s |
| Background work settled | book (`.txt`) | 451s | 414s |
| | book (`.pdf`) | 1360s | 1320s |
| | web article | 479s | 482s |
| Ask, full answer (3 Qs) | book (`.txt`) | 14.1 / 16.8 / 18.0s | 15.5 / 13.4 / 21.7s |
| | book (`.pdf`) | 13.5 / 20.2 / 31.0s | 12.0 / 19.5 / 28.7s |
| Ask while a later doc ingests (3 Qs) | book (`.pdf`) | 17.6 / 11.9 / 27.7s | 18.1 / 23.8 / 45.2s |
| Ask on the web article (1 Q) | web article | 119.3s | 16.3s |
| 5 flashcards, fast mode | book (`.txt`) | 23.5s | 24.7s |
| 5 flashcards, slow (a card refilled) | book (`.txt`) | 36.3s | 32.7s |
| Teach-back evaluation | book (`.txt`) | 4.2s | 5.7s |
| Store size, SQLite / vectors | book (`.txt`) | 6.4 / 2.0 MB | 6.3 / 2.0 MB |
| | book (`.pdf`) | 9.9 / 3.9 MB | 9.9 / 3.9 MB |
| | web article | 11.2 / 5.1 MB | 11.3 / 5.1 MB |

`time_flows.py` times the reader flows only after background work has settled: section summaries
run for minutes after `complete` (the `.pdf`'s take about 22). Card time is bimodal — about 24s, or
33-40s when a card fails the grounding check and is refilled — so hosts are compared mode to mode,
never averaged; the `.pdf` deck spiked once to 100s, so the slow mode has a long tail. **The single
web-article Ask is not yet a trusted number**: the two runs gave 119s and 16s, and 16s matches every
other Ask, so 119s is an outlier that more samples must confirm or discard before the figure gates
anything. The only non-local traffic in either run was to the Wikipedia host the plan ingests; no
reference-link checks fired (I-58).

**Not in 0.13.2.** Intel and AMD integrated graphics are refused as `no_accelerator`, though Ollama
serves them through Vulkan. That covers most current Windows laptops, and whether to admit them is
decided in 0.13.3 once one has been timed on `qwen3.5:4b`; AWS has no such machine. Code signing
(SmartScreen warns) is not in it either — see below.

**0.13.4: company networks.** A company laptop behind a TLS-inspecting proxy failed every model
download (I-59). Verified on AWS Windows Server 2022, m6i.xlarge with no GPU, behind mitmproxy with
its CA in the machine store and set as the Windows proxy: 0.13.3 reproduced the laptop's screen;
0.13.4 over it downloaded the embedder, installed both optional encoders, ingested a web article and
an arXiv PDF by URL, reached OpenAI in Hybrid mode, opened the problem report in Notepad, and kept
loopback off the proxy. Smoke there: 120 pass, 0 fail, 57 skip. Ollama ignores the Windows system
proxy and PAC files are not read; a PAC-only first run names the setting to change (#155, closed by #351).

**0.13.5–0.13.7: a driver is not a usable card (I-60).** Verified on AWS g4dn.xlarge, Windows Server
2022, T4 with the AWS GRID driver (WDDM), no proxy, installed by the one-command installer. Card
enabled: the chat-model install loaded it at once, Ollama held all 3.44 GB on the T4 through Vulkan
(17s warm), and with the CUDA runner through CUDA; three documents ingested (a Wikipedia article, 645
chunks; an arXiv PDF, 81; a text file, 11), questions answered in 5-14s with citations, 2 of 5 cards
survived the grounding check, a review rescheduled, teach-back scored 98 right and 0 wrong. Card
disabled with the driver left on disk: warm-up measured 0 B on the card, refused with `gpu_unused`,
unloaded the model and showed the banner in the same session; questions, cards and teach-back were
refused with the key message, while reading, search, reviews and a new ingest worked, and Hybrid with
a bad key said so. Installing the CUDA runner cleared the verdict and the next launch measured again.
A split GPU/CPU offload is reported and bannered, measured on a Linux T4 (#156, closed: about 5x
slower answers); no consumer laptop GPU or integrated graphics has been measured.

**0.13.8: private mode with no connection (I-61).** A desktop demo with Wi-Fi off showed an empty
library with nothing in the backend log: TanStack Query paused every request after the webview's
`offline` event. Verified in headless Chromium against the installed 0.13.1 UI (empty) and the fix
(14 documents), and on a backend whose outbound traffic went to a refusing proxy: ingest, search,
Ask with a citation, cards, review, teach-back, notes and summary, with zero outbound attempts. The
macOS app itself was not run with Wi-Fi off.

**0.13.9: the AppImage on current distributions (I-62).** The AppImage opened a blank window on
Fedora 44 and Bluefin. It bundled an old libwayland that the host's graphics drivers could not
load against. Graphics libraries now always come from the system, and CI opens the AppImage under
Wayland against the newest Fedora, Arch, Ubuntu and Debian drivers (PR #152).

**Signing.** The installers are unsigned, so Windows SmartScreen shows "unknown publisher"
(click More info -> Run anyway). The free route is SignPath Foundation, which signs OSS builds at
no cost; the repo qualifies (public, Apache-2.0). The application is the owner's to submit (it needs
a 2FA'd GitHub account); once approved, a signing step in the Windows job submits the built `.exe`
and gets it back signed, publisher "SignPath Foundation". macOS has no free path (Apple Developer,
US$99/yr), so it is out of scope here. Linux needs none: the `.deb`/AppImage ship `.sha256` files
the wrappers verify.

**Seams kept for the hosted version and mobile.** The host verdict has one owner,
`host_support.py`, served over HTTP, and the installers copy it under test. The default model lives
in `model_registry.py`. The engine is a setting (`llm_mode`) behind LiteLLM, and embedding,
retrieval and the learner record never move with it. Desktop-only code stays in `luminary-host` and
`src-tauri`, so the same backend can serve from a server.

**Exit gate.** First run completes with no terminal on a Windows and a Linux machine that has never
seen Luminary; each host's verdict names the accelerator it actually has, proven by a platform-pinned
test and a Windows CI job; `make smoke` green on Windows and against the bundled macOS app; #24,
#99, #110, #154, #155 and #156 closed. #110, #154, #155 and #156 are closed; #24 and #99 moved to
0.18.0 and this gate runs in Checkpoint C's hardware session (§7).

### 3. Gates you can believe — 0.14.x

`make ci` and `make smoke` green together, with nothing quarantined to keep them so. **Done
(#176-#183).** Local green is necessary and not sufficient: GLiNER memory pressure has produced
GitHub-only failures that no local run reproduces.

- **#50, done:** 0 `unstable` markers and 0 GitHub-only skips (was 27 tests and 5); 11 of the 27
  were failing deterministically and are fixed. 96 copies of the DB fixture are one `memory_db` in
  `conftest.py`; 33 bespoke ones remain. The original flake's mechanism is still unknown.
- **#101, done:** the extractor doubles are one `stubs.MockEntityExtractor`, checked against the
  real signature by `test_stubs.py`; the `integration_http` tests run on GitHub again. Why the
  `to_thread` wrap made timeouts worse is not investigated and stays recorded on the issue.
- **#157, done:** the report was already on master (`database.py`, timed from the first completed
  write); `test_write_lock_report.py` proves it names the holder and not a victim.
- **#88, done:** 0 `database is locked` under 60 concurrent `/qa` calls during `make smoke` (was 48),
  all 60 answered. One write held 2.5s, below `busy_timeout`; it began as the burst arrived, cause unconfirmed. The same
  runs found chunking importing torch inside its write transaction, a 12-43s hold, now fixed.
- **`make smoke` green:** 151 passed, 0 failed. S122 needs the internet and was skipped offline.
  Six more skipped on an empty library, then passed once one held a PDF with figures. S139's
  entry-point check never runs: no document here yields a prerequisite edge. Run against a
  source backend from the release commit, not the bundled app.
- **0.14.1:** one flake mechanism found (whether it was #50's original is not established).
  `:memory:` gets `StaticPool`, one connection shared by every session, so a background session's
  rollback erased the test's write.
  `memory_db` is now a per-test file copied from a schema template (#192); the bespoke
  `:memory:` engines keep the defect (#195). Also a macOS screenshot pastes into a note (#193).
- **0.14.2:** the reader no longer opens a document on the previous document's note (#194).
- **0.14.3:** favourites, note-editor list and task editing, and fewer flashcards that ask why
  when the text never says (#198). The favourites counts moved into repos to keep the SQL ratchet.

This rung exists to shrink as the ladder runs. It grows only if a later rung breaks the
no-new-quarantine rule, and that is the signal to move it back up.

### 4. Stores that agree, output you can measure — 0.15.0

**Done:**
- The graph moved into SQLite, so a note and its graph edges commit together (#65).
- Ingest and reindex read the same entity sample, and the sample size is stored and shown (#63).
- `run_ingest_eval.py --all-documents` measures the md, txt and epub paths (#97). The library has no docx.
- Audio ingested before 0.7.5 is given sections at startup (#97).
- Text before a document's first heading is kept (I-30).

**Kept on purpose:** a long book's entities still come from an even 500-chunk sample. That sample
finds 16–18% of what a full GLiNER scan finds, and a full scan costs about 0.08 s per chunk
(PR #217).

**What a user receives is measured before it is a default.** The slow-host context budget (750
tokens against 1500) trades answer relevance for citation support on `paper` and has no consistent
effect on `book`; faithfulness was not measured (`backend/app/config.py`,
`QA_CONTEXT_TOKEN_BUDGET_SLOW_HOST`). Note search's semantic arm finds a note from a query sharing
no word stem with it at recall@1 0.64 and @5 0.79, measured on short notes only (#100,
`docs/eval-coverage.md`). **Suggested questions (#66): each must quote the passage that answers it
(PR #288, 0.16.0).** Over two 200-question runs per arm on 50 documents, questions answered "not in
the text" fell from 13.2% and 13.0% to 11.0% and 8.8%. That flag is a phrase match; a hand-read of one
run found about 16 truly unanswerable questions before and 13 after, so the effect is real in
direction and small. A suggested question is answered from the documents only, never from general
knowledge: on 11 factual questions, three runs each, general-knowledge answers under source chips went
from 7, 7 and 6 to none, and real answers without a citation stayed at 0, 0 and 1. #66 stays open:
an answer saying the text does not cover the question still shows source chips. The same bar covers
Ask on a false premise (#158), web chunk hygiene (#159) and flashcard quality:
0.53 of delivered cards are good, and no checker applied after generation lifts that above 0.62 (#191).
A prompt that asks for a reason only where the text states one, plus a check that rejects unnamed
subjects, raised hand-graded good-among-delivered from 0.49 to 0.71 over two local runs (2026-09-29).
Choosing the sentences in code before the model writes a card (#191, `FLASHCARD_UNIT_SELECTION`)
beat that prompt in every document type on two blind runs over 19 library documents, 0.69 and 0.73
to 0.84 and 0.88, and is on by default since 0.14.4. Moved to 0.16.0 (#222): the unit path ignores
the difficulty choice, stores it on the card anyway, and gives no Bloom level
(`backend/app/services/flashcard_generators.py`, `_unit_cards`). "Hard" as worded today asks for
analysis the sentence does not state, so it needs its own design and a graded run. The remaining misses
are speakers the source mislabels (the Gita's chapter headings name the wrong speaker) and misread
text.

**Card quality is gated by people, not by the flashcard eval's judge (#160, closed 2026-10-20).**
Against the owner's ratings of 82 cards, no qwen3.5:4b judge tracks quality (Spearman 0.04 to
0.13), so `make eval-flashcards`' judged clarity cannot show a generator change in either
direction (`eval-coverage.md`). The gate is the step 4 gate: at least 6 in 10 kept and correct
and at most 1 in 10 discarded, on two fresh runs, with framing rated by the owner and correctness
checked against the source. The chapter path passed it (15/17 and 17/18, #305). The Practice
panel's unit path has not (#330). The branch `fix/flashcard-clarity-160` is kept and not merged.

**A novel false premise is a limit of the local model (#158, closed 2026-10-20).** The premise rule
(#218) corrects a premise that near-misses the document's wording: 0.57 on 7 rows against 0.43 and
0.14 before it, and `make eval-false-premise` holds it at 0.50. The three rows whose premise is
novel fail with qwen3.5:4b and gemma4 alike, although the correcting passage is retrieved. A
candidate default model is run on those rows before it ships; one that corrects them reopens #158.

**Query-time graph expansion is removed from `/search`; do not restore it.** It bought nothing:
`run_eval.py --ablation`, 2026-09-21, dev library, GLiNER held resident and the arms confirmed to
diverge. On the shipped funnel (rrf+rerank), HR@5 was identical with and without expansion on all
five sets (book 40, paper 40, legal/play/study 60 rows), and MRR moved by at most 0.003 either way,
less than one question. It also ran only while GLiNER was resident, three minutes after launch or an
ingest. Not measured: the chat `graph` node, which reads the graph directly.

**The graph moves from Kuzu into SQLite tables; the graph features stay.** Decided 2026-10-01. Kuzu
is used as an edge store: every Cypher statement is a one-hop pattern, with no variable-length path,
and traversal already ran in Python (the learning path's BFS and topological sort). What decides it is integrity, not speed. Measured on the dev library, 2026-10-01:

| | Kuzu today | Same data in SQLite |
|---|---|---|
| Size (27.7k nodes, 97.5k edges; `CO_OCCURS` is 82%) | 225 MB | 24.7 MB |
| Read queries the app runs (Map, chat graph node, suggestions, concepts) | 0.6–11.7 ms | 0.2–9.7 ms, once `ANALYZE` has run (one query took 53 ms without it) |
| Writing 7,000 edges, one transaction | 1.81 s | 0.033 s |
| `CO_OCCURS` edges of deleted documents (#204) | 40,977 of 79,770 | impossible with `ON DELETE CASCADE` |
| Chat graph node's top-10 co-occurrences from deleted documents (#205) | 64% | — |
| Notes: deleted but still a node / never given one (#65) | 74 / 29 | one transaction with the note row |

The port removes #65's drift, #185's event-loop blocking and the Windows lock by construction, and
puts one store rather than two behind 0.17.0's library scope and snapshot. It does not fix what the
graph holds:
- Entity `RELATED_TO` and `PROMOTED_FROM` had no writer. Their readers are removed, and the import
  counts their rows rather than copying them (#161).
- The LLM prerequisite extractor had no producer; it and its readers are removed (#227, see
  Abandoned).

The port keeps the path to a hosted version open: foreign keys with `ON DELETE CASCADE`, portable
SQLAlchemy only (no FTS, no SQLite-only upsert), all of it in `repos/`. One database per library
(0.17.0, §6) or Postgres then takes the graph with the rest of the schema. Graph queries are not what a server scales on; inference and extraction are.

**Built:** every graph domain is in SQLite behind the unchanged `GraphService` facade
(`backend/app/services/graph.py`, repos in `backend/app/repos/graph_*_repo.py`), and each graph row
cascades from the row it describes (I-63). `/search` no longer expands through the graph. A library
from before 0.15.0 is copied on first launch, domain by domain, in one verified transaction each;
`graph.kuzu` is only read (`backend/app/services/graph_import.py`). On a copy of the dev library,
2026-10-01, the import took 0.83 s and `backend/tools/graph_parity.py` explained every Kuzu row it
left out: 17,830 entities with no document, the 54,103 edges and 4,959 `SAME_CONCEPT` links that
pointed at them, 2,603 self-pairs and 1,255 diagram nodes of deleted documents. Nothing in SQLite
was absent from Kuzu.

**#185 is closed**, with no event-loop fix needed: the timeouts came from the upload e2e test sharing
the `:memory:` connection (#219). A 24-run alternating A/B, v0.14.5 against master, showed no e2e
timeout on either arm. GLiNER extraction itself still runs inline (I-2).

**The upgrade test passed** on `master` at `6b246437`, 2026-10-02. The input was a copy of the dev
library last opened at revision `f1a2b3c4d5e6`. Results:
- Migrations reached head.
- All three graph domains imported with the parity run's skip counts.
- The 4 audio documents without sections went to 0.
- The document, note and flashcard counts did not change.
- `graph.kuzu` was byte-identical afterwards.

`kuzu` stays a dependency for the import until 1.0.0-rc, which deletes the import and tells users to
delete `graph.kuzu`.

**Retiring `content_type` is not a mechanical refactor, so it moved to 0.16.0 (#223).** `form`,
`domain` and `register` are written at ingest by `_persist_classification`; the quality ratchet
counts `content_type` references per file, shrink-only.

*Built in 0.16.0:* policy reads the measured facets. `DocumentProfile.of(doc)` takes the stored
`form`, `domain` and `register`, and the legacy columns answer only what was never measured;
chunking dispatches on the form (`route_chunker`), and context expansion and the story card prompt
follow it. Two `classify_form` defects surfaced in the measurement and are fixed from what the form
means: `entries` needs dated units that divide the text, not dates anywhere (timestamps in a
book's query examples made the Iceberg book a journal and cut it into 199-character chunks), and a
long document whose titled divisions split into titled topics is a `reference` (a markdown tutorial
in Parts read as prose). Both definitions were revised once each after a library document failed
validation (timestamps were first counted as dates; a tutorial's "Part" headings first hid its
depth), so the library shaped them more than a held-out set would have.

The labelled corpus now carries a `form` per document (`tests/fixtures/content_type_labels.json`),
labels proposed in #294 and not yet reviewed by the maintainer. 10 of its 14 files are in the
checkout and all 10 are classified as labelled; the other 4 skip.

Measured 2026-10-13, one isolated backend per rule on the same six documents, the label rule on
`master` and the form rule on the branch, the cross-encoder confirmed loaded. The Iceberg book
(1,469 chunks) and the tutorial (178) chunk exactly as under the label; only `ml_notes` changes
chunker, `entries` -> `article`. Of 40 figures (HR@5, MRR, nDCG@10 and search failures, five
goldens, rerank on and off), 36 are equal to four decimals. The four that move: notes without
rerank, MRR 0.9375 -> 0.9667 and nDCG@10 0.9531 -> 0.9750; the tutorial with rerank, MRR
0.5485 -> 0.5496 and nDCG@10 0.6355 -> 0.6365, from BM25 statistics shared across the corpus
since its own chunks are identical.

*Open:*
- A library ingested before 0.16.0 keeps the forms the old classifier stored, which context
  expansion now reads; `app.scripts.remeasure_domain --apply` re-measures them, and nothing runs it
  for a desktop user.
- The wire and the column: the API, the frontend's reading profiles and filters still take
  `content_type`, and the column is not dropped.
- `make eval` uploads every corpus document as `book` (`evals/lib/manifest.py`), so committed
  baselines for non-book goldens were measured on documents labelled as novels.

YouTube ingest (#162) is re-verified on the macOS dev backend (2026-10-10): download, transcript,
a cited answer with its timestamp, and the 503 when ffmpeg is missing. The bundled app, Windows,
Linux, the browser flow and a multi-chunk video are not verified, and #162 stays open.

Then Checkpoint B: the app is stable enough that the next three rungs open it to the network.

**Checkpoint B gates still to run** (table under "Checkpoint releases"). Each one is recorded here
when it passes, or named in the release notes as not exercised:
- [x] #100 measured (above). #66 moved to 0.16.0 with its measurement. #158 ships open and the release notes say so.
- [ ] `make ci` on GitHub at the release commit; `make smoke` against the bundled macOS app.
- [ ] `make smoke` against the bundled app on Windows; `desktop-installers.yml` green.
- [ ] `make eval-all`, `eval-notes`, `eval-summary` and `eval-flashcards`, compared on one corpus fingerprint.
- [ ] `make verify-dock`, `make verify-citation`, `make measure-ttft`.
- [ ] The manual pass on a machine that has never seen Luminary, per platform.
- [x] Upgrade from a 0.14.5 library (above).

### 5. Device auth and pairing — 0.16.0

The gate is that an unpaired origin or a revoked device is refused, proven by a test that fails when
pairing is removed.

**Pairing is per device, not per origin.** A one-time code shown by the desktop app is exchanged for a
named, revocable token that is stored hashed. 0.18.0's server, and 0.21.0's phone and extension
all reuse it; an origin allowlist would serve the extension and nothing after it. `HostGuard`
(`runtime/request_auth.py`) pins loopback against DNS rebinding, and that pin may only widen when authentication is on.

*Built (branch `feature/device-auth`):* `RequestAuthMiddleware` (`runtime/request_auth.py`) resolves
every API request to a `Principal` (`types.py`): `local` for the app, `device` for a bearer token.

| Request | Answer |
|---|---|
| `Origin` equal to the request's own origin, or Vite's (full mode only) | `local`, no token |
| No `Origin`, `Sec-Fetch-Site` absent, `none`, `same-origin` or `same-site` | `local`: the shell, smoke, evals, same-origin reads |
| Any other `Origin` (including `null`), or `Sec-Fetch-Site: cross-site` | 401 without a valid token |
| `Authorization` present | a valid unrevoked token or 401, whatever the origin |

The same-origin rule reads `Host`, so the desktop shell's random port and a remapped Docker port need
no configuration. In public mode only `/api/*` is guarded; the SPA's files and the root probes are not.
Codes (`services/devices.py`) are 8 characters, live 5 minutes in process memory, are spent on use,
and die after 5 wrong guesses; a new code replaces the last. Tokens are `lum_` plus 256 random bits,
stored as SHA-256 in `devices`, and a revoked row is kept (the panel folds all but the latest 3).
Pairing reaches beyond loopback only on a server that sets `LUMINARY_ALLOWED_HOSTS` (§7). `POST /devices/pair` is the one
unguarded route; minting codes, listing and revoking are `local` only (Settings > Devices).
`tests/test_device_auth.py` and `scripts/smoke/S255.sh` (run in both modes) are the gate. Both
halves were shown failing: with the middleware removed, `test_an_unpaired_origin_cannot_write`
fails (200, the write lands); with only the `revoked_at` check in `resolve_token` removed,
`test_a_paired_device_is_admitted_until_revoked` fails (200 after revocation) and nothing else does.

*Open:*
- A paired browser origin cannot read responses yet: `Authorization` forces a CORS preflight, and
  public mode has no CORS. That lands with the first browser consumer (0.21.0).
- Not run in the desktop shell; the Settings panel was driven in a browser against `make dev`.

A token resolves to a principal. 0.17.0 hangs the request context off that principal, so the token
shape is decided with the tenant seam in view, not retrofitted to it.

**Chapter practice: questions written at ingestion, offered at each chapter's end (#231).**

*Built:* chapters come from heading text ("Chapter 3.", "Part II.", numbered headings that
count up), else from ~30k-character windows labelled by page range or by their first topical
heading, never by an invented title; a document under 40k characters is one chapter
(`services/chapters.py`). Per ~3.5k window the model writes 1-3 study notes and each becomes one
gated card (`services/flashcard_chapter.py`). Cards are stored `fsrs_state='held'` with no due
date and a `chapter_id`, so they stay out of the review queue. Ingestion writes a document's first
two chapters (`services/chapter_cards.py`); `services/chapter_backfill.py` writes the rest one
chapter at a time for documents read in the last two weeks: the chapter being read and the next
whenever the runtime is free, later ones only when the machine is idle (mains power, no question
for five minutes, processor not busy, nothing ingesting), and only if the model is loaded or fits
with 2GB to spare. It adds no model and no serving slot (I-31), runs as background calls that
yield to the learner, and unloads a model it loaded. Measured on qwen3.5:4b over 12 chapters, two
blind runs against the unit path: core ideas covered 0.27 -> 0.56 and 0.26 -> 0.54, sound cards
0.77 -> 0.87 and 0.74 -> 0.92. Cost on the 4B: DDIA chapter 3 (74k characters) took 261 s for 34
cards, so a 30k-character chapter is under two minutes against roughly twenty to read it.

Practising a chapter draws the number of questions the learner picks, at random with unpractised
cards first, and moves only those into FSRS (`POST /sections/{doc}/chapters/{id}/practice`, `draw`);
the rest stay held for the next draw. The reader offers it once reading moves past a chapter with
held cards (Practice, Later, Don't ask for this book, stored per document) and opens the dock on it
(`ChapterPracticePanel.tsx`). The dock's Practice tab and Study both list each book's chapters
(`DocumentChapters.tsx`); "Random chapter" favours unpractised chapters 3:1.

Shipped in 0.15.3, after a manual run in the browser on the dev server.

*Open:* the reader offer, the chapter panel and the Study list were not run in the desktop shell
before release. Fiction is the weak kind: sound
0.69 and 0.82 of chapter cards on the 4B against 0.89 and 0.93 for non-fiction, the failures mostly
characters confused in first-person narrative (who shivered, who is ill, Ahab for Ishmael).

0.15.4 bounds every Ollama we start (I-64), paces unattended model calls (Settings > Background
work) and writes a new book's first chapters before any backfill.

*Open:* paced against unpaced GPU duty was never measured on a real ingest, only in
`test_concurrent_unattended_callers_keep_the_pace`: both profile runs ran on a saturated host. A
new book's first chapters still share the background slot with up to three deferred section
summaries (`section_summarizer.py:364`). The backend peaks near 4.6 GB while GLiNER runs; beside
the 4B and a 7B vision model that leaves a 16 GB host little headroom, and no 16 GB host was
measured.

### 6. An architecture that can take tenants — 0.17.0

**Only the seams that are expensive to add once users have data.** There is no tenancy UI and no
billing; hosted multi-tenant is after 1.0 (Deferred). On desktop every seam carries a single value.

**Libraries are separated by root, not by row** (decided 2026-10-26). Each library's SQLite file,
LanceDB tables, graph and files live under `library_root(library)`, and a request opens its own
library's stores. Isolation is then structural: no query can reach another library's file, where a
`library_id` filter on some 500 repo methods would be one omission from a leak. A later shared
database takes a library through snapshot and restore rather than a column backfill.

| Seam | What it means | Now |
|---|---|---|
| A library root per library | A library's stores open from its own root; no store is a process singleton over one `DATA_DIR`. The nine unused graph `library_id` columns are dropped (#388) | Built: the database, LanceDB and the graph open from `library_root(library)` (#392), and the nine columns are dropped in place (#388) |
| A request context | `principal` and `library` flow from the auth middleware to whatever opens a store, background workers included | Requests: a `Principal` carries its library, and `RequestAuthMiddleware` runs the request in it; a device pairs into the library whose app showed the code, recorded in the default library's `devices` table. `tests/test_library_binding.py` holds it through HTTP. Background work: a library's enrichment queue, ingestion registry and startup backfills start in that library the first time the process serves it (`runtime/library_work.py`), and the one chapter backfill visits every open library, held by `tests/test_library_workers.py` |
| One path resolver | Direct `DATA_DIR` joins go through a resolver that takes the library, so each tenant gets its own root, or later an object store | Built: `app/storage.py`, held by `tests/test_storage_roots.py`; `library_root` takes the library |
| Per-library settings | `get_settings()` splits into process configuration and per-library or per-user preferences (`llm_mode`, keys, model picks). API keys move to storage scoped to the principal | Built for preferences: `get_settings()` holds only what the environment sets, and the choices a user makes live in each library's `settings` table. The two caches over that table (`settings_service`, `background_prefs`) are keyed by library and loaded when the process first serves it, so engine mode, model picks and pacing are each library's; API keys are the machine user's, in the keychain and the default library's rows (`tests/test_library_preferences.py`). A key per principal is deferred to the hosted work (decided 2026-10-28): on desktop every principal, the app and its paired devices, is one person |
| Shared-resource audit | Model residency, `MODEL_LOAD_LOCK`, the write-lock watchdog and the background queues, checked for anything that assumes one user. Fairness waits for the hosted work; correctness does not | Done. Two defects, each with a test that failed before its fix: the settings caches above, and the busy report naming write holders from every library's database although only its own file's writer can hold the lock (`tests/test_write_lock_report.py`). Machine-wide by design: model residency, `MODEL_LOAD_LOCK`, the LLM admission slot, model downloads, eval and model-lab run registries (run status, no library content). Keyed by document id and reached only after the request's library has found the document: ingestion progress and the chapters being written |
| A layer-linter rule | `layer_linter.py` fails when a store handle is opened below the API without a library. Without it the seam decays | Built: an engine, a session factory, a LanceDB, SQLite or Kuzu connection opens only in the module that resolves the library (`STORE_OPENERS`), held by `tests/test_store_handle_rule.py` |

**Order of work.** Each batch is a few PRs and ends in a manual test pass on the app (Code quality
to 1.0). Chapter card quality and the Ask fixes are not on this rung: they run beside it, so
open-ended research cannot hold the architecture back. Card quality lands by Checkpoint C (§7), the
Ask fixes in 0.20.0 (§9).

| Batch | Work | Why it is here |
|---|---|---|
| 0. Close-outs | **Open: #211 and part of #231; the rest closed** (row 0.17.0 above). Fix plain-text books stored out of order or under prose headings (#332, #333). Measure #252, #286 and #307 on a fresh library (`make eval-full`, `make eval-topics` for F1 ≥ 0.70 on d2l, thinkpython2's first chapter cards, Usher's register) and close or reopen each with the numbers. Fix the CI `database is locked` flake (#211). Put #100's measurements (§4) on the issue and close it or narrow it to what is unmeasured. Run the chapter practice offer, panel and Study list in the desktop shell (#231) | The fixes are merged and need a number to close; #211 fails PRs at random for the whole rung |
| 1. SQL into repos | **Done** (#337, #338, #339). The last 79 statements outside `repos/`: the two retrieval services (6, under the `retrieval-change` gate: `make eval-full` scores equal when both builds read one library), the chat runtime (31), the ingestion and concept workflows (25), scripts (16) and `main.py` (1). No behaviour change beyond two bugs found on the way (CHANGELOG) | The scope is then added in repos alone, which is what the layer-linter rule checks |
| 2. Schema | #223's wire and column, in this order. (a) **Done (#341).** A `kind` derived from format, form and domain on every document response, with the list filter and counts; the label is not stored (decided 2026-10-20; 9 of 69 dev-library documents relabel). (b) **Done (#344).** The frontend's badges, filter chips and reading profile read `kind` and the facets. Stale and wrong forms now show as wrong labels: re-measure the forms of documents from before 0.16.0 (`app.scripts.remeasure_domain --apply`; 9 of 69 change on the dev library), and DDIA classified `entries` by its dated citations is fixed (#343, #345). (c) **Type menu, search and chat done (#346, #347); upload done (#359).** The type menu and the upload picker write facets marked `facets_source = "reader"`, which ingestion and `remeasure_domain` keep rather than re-measure, so only a reader's own choice overrides a measurement and classifier fixes still reach every other document; a detected type is shown, never sent. Search and chat filter by the kind. Ingestion, NER and the entity graph decide from the profile and the format (#361); fallback suggested questions and auto-collection names from the measured profile and the kind (#362). The documents API carries `kind` alone: responses, the list filter, facet counts, `PATCH` and the upload form (#380). The auto-tagger's entity types follow the measured domain: a technical work gets concept tags only (#383; on the dev library its prune removes 42 tags from 12 documents, about 32 of them noise). The domain question names two labels and no longer calls the Federalist Papers, the Gita or *Moby-Dick* technical (#381, #383; 54 to 58 of 58 held-out documents). The domain is asked of every document but source code, whose shape settles it, including link imports and rows typed `tech_book` or `tech_article` (#384; 32 of 33 such documents stay technical, the 33rd is the Federalist Papers). (d) **Done (#387).** `a96d0035d8f0` writes down the facets the legacy columns supplied and `6066079ed434` drops `content_type` and `is_technical` in place, never by a table rebuild, which would cascade into every card (I-69). Ingestion, the profile and the card genre read the facets alone. On a copy of the dev library all 70 documents resolve the same form, domain, register and kind after the upgrade, and all 68 tables keep their rows; `tests/test_drop_content_type_migration.py` upgrades a 0.16.2-shaped library. Existing LanceDB tables keep the unread field until the re-embed rail rewrites them. Separating libraries moved to batch 3, by root rather than by a `library_id` column (§6) | Migrations are one-way (`releasing.md`); one batch needs one upgrade test, not two |
| 3. Library context (#388) | `principal` and `library` from `RequestAuthMiddleware` to every store handle; `library_root` takes the library, and each library's database, vectors and graph open from it, in requests and background workers alike; the layer-linter rule; a test that a second library sees none of the first's documents, notes, cards, vectors or graph rows | The first two parts of the exit gate |
| 4. Snapshot and the re-embed rail (#390) | The snapshot format and restore, then a resumable re-embed, proven against the current 384-dim embedder: a re-embed killed midway and restarted matches a clean run. **Snapshot and restore built** (`services/library_snapshot.py`, `app.scripts.library_snapshot`): one `.tar.gz` of the database through the backup API, the vector tables pinned to the versions read first, and the library's folders, with a manifest of schema revision, embedder and file hashes; API keys and the device registry stay out. A restore goes only into a new library's empty root and refuses a newer schema, another embedder or a damaged file. A restored library answers `/documents`, search and card queries as the original (`tests/test_library_snapshot.py`); the dev library's 416 MB database snapshots to 75 MB in 7 s and restores and migrates in 5 s, every table's rows kept. **Re-embed built** (`services/reembed.py`, `make reembed`, with the app stopped): each vector table is rebuilt from the database into `vectors.next` a fixed page at a time, a concept's vector as the centroid of its evidence chunks, and swapped in once every table holds exactly the database's keys; the replaced folder stays as `vectors.previous`. A run killed midway resumes and matches a clean run bit for bit, and a vector the app writes meanwhile refuses the swap (`tests/test_reembed.py`). On a copy of the dev library, a run killed after 2,304 chunks resumed and rebuilt 49,910 chunks, 113 notes, 1,009 images and 18 concepts in 18 minutes (on a loaded machine), dropping 6 note and 2,465 image vectors whose rows are gone, 380 concept vectors whose evidence chunks are gone, and the retired `content_type` field; the folder went from 244 MB to 98 MB | The last two parts of the exit gate; a snapshot is a copy of one library's root, so it follows batch 3 |
| 5. Settings and shared resources (#389) | `get_settings()` split; API keys scoped to the principal; the shared-resource audit, with a test for each defect it finds. **Built**; a key per principal waits for the hosted work (§6 seams above) | Not in the exit gate, so it follows the batches that are; preferences already sit in each library's own database |

**The snapshot/restore format and the re-embed rail ship in the same rung.** Moving to a multilingual
embedder regenerates every vector in every library, and 0.x is the last point at which the
compatibility promise is weak enough to absorb that. The argument is about the machinery, not the
model: a resumable, restartable re-embed plus the snapshot format is the same work that library
export, a server restore and the OKF projection need (I-21). It is proven against the current 384-dim
embedder, where a wrong answer costs nothing. #48 (model-change configurability) is the settings side
of the same rail.

### 7. Your own server — 0.18.0

**Luminary on the user's own cloud.** The container is most of it already: `Dockerfile` plus
`LUMINARY_MODE=public` serves the SPA and the API on one port, and a compose volume holds the library.
**Serving beyond loopback is opt-in (#511).** `LUMINARY_ALLOWED_HOSTS` widens the `Host` pin to
the names it lists, and then a client whose address is not loopback is admitted by a device token
alone, whatever its `Origin` or `Host` say: a direct client writes both. A headless server mints
pairing codes from its own loopback (`python -m app.scripts.pairing_code`). Unset, compose's
`127.0.0.1` binding and the loopback pin stand. A port published beyond loopback without the setting
is guarded only by `Host`, which a non-browser client sets at will (`docs/install.md` says so). A
browser cannot pair yet, so the SPA is usable only on the server itself.

**A server with no GPU is an unsupported host.** `host_support.local_inference_support` answers
`container_without_accelerator` for a CPU-only container, so every local call is refused. Cloud mode
with the user's key is the answer (engine modes, 0.13.x), and this rung's gate proves it builds an
enriched library.

**Checkpoint C also closes what Checkpoints A and B left open.** It cannot be tagged while a `bug`
milestoned to Phase I, II or III is open, so this work is on the 0.18.0 milestone and starts now,
beside 0.17.0, rather than after it:

| Track | Issues | What it needs |
|---|---|---|
| Hardware session | #24, #99, #162; #155 and #156 closed | The runs below |
| Defects the 2026-10-21 runs found | #355; #354, #356, #357 and #358 closed | A `bug`, so it holds the tag. It closes on a CI check of the `.deb`'s `Recommends` |
| Gate and release hygiene | #211 and #476, open; #231, #382 closed | #211's 60-run bar failed: 8 of 60 Windows runs lost a test worker, exit status 1, in in-process ingestion tests; 3 of 20 on 0.18.1, with pytest-timeout ruled out (#522) |
| The Practice panel's cards | #330, carried to 0.19.0 | The step 4 gate on the unit path (§4). Rated 2026-11-17: 5 of 13 and 8 of 19 kept and correct, 38% and 53% discarded |
| Ask on what the documents do not say | Moved to the Ask track, landing in 0.20.0 (§9) | 0.18.0 already carries the connector track |
| Sources become connectors | #348, #431–#438, #467; #430 fixed (#464) | Below |

#### Sources become connectors

**A connector fetches; the core ingests.** A connector turns a locator and credentials into a source
bundle. Parsing, chunking, embedding, citations and cards stay in the core, so a connector cannot
change what grounding means. YouTube (public) and O'Reilly (private) are connectors; the core no
longer imports either itself (#467).

| Decision | What forces it |
|---|---|
| A connector is a separate process that speaks JSON lines over stdin and stdout and writes a bundle directory | Inside the backend a connector could read every credential and the whole library, collide with the bundle's pinned dependencies, escape I-71 and take down the one worker. Across a pipe its licence is independent of Luminary's (Apache-2.0 source, AGPL-3.0 builds) |
| Transcription stays in the core | faster-whisper pulls PyAV's GPL x264/x265 (the `media` group). The YouTube connector hands over audio and captions |
| Re-import reads the stored bundle and never runs the connector | Credentials expire and the user may be offline. Re-import already mistakes O'Reilly and YouTube documents for web articles (#430) |
| File upload and single-page URL import stay in the core | They are formats, not sources |
| Multi-page web content is imported, not searched live: an HTML book or a Confluence page tree becomes one document with chapters (#348) | Citations, the reader locus and chapter cards then work unchanged. The local default model is weak at tool calling, so MCP is at most a fetch transport |
| xerj is not a connector | It indexes local folders only, and its `file:line` hits come from a second index and embedder that citations and cards cannot use |
| **The core hosts no connector (decided 2026-11-04).** Public connectors live in [`nupsea/luminary-connectors`](https://github.com/nupsea/luminary-connectors) (Apache-2.0), YouTube first. O'Reilly lives in the maintainer's private repo, `nupsea/luminary-personal-connectors` | A licence covers code, never a source's terms. O'Reilly's Membership Agreement (updated 2024-10-09) prohibits "automated retrieval mechanisms" to download content and use "as input or a prompt to a machine learning or AI system", and the connector gets past the site's bot defence, so it is not published. YouTube's terms (2023-11-06) bar downloading "except as expressly authorized by the Service"; publishing its connector opt-in, with those terms shown before install, is the maintainer's decision |
| The SDK lives in this repo (`packages/luminary-source-sdk/`); connectors install it from here until #438 publishes it | The contract changes with the importer that validates it. Connectors in another repo pay with paired PRs while it moves, so the protocol settles in #435 before they are written |
| Third-party connectors live in their authors' repos, listed in a catalogue (#437) | Luminary hosts no code for a source whose terms it has not read |
| Re-sync only for a folder source (0.21.0, #459); a URL import never re-syncs | A changed item reparses into the same document. When highlights, clips or cards would move, it waits for the user's confirmation, as reparse does; it never moves them silently |

| Batch | Stage | Issue | Work | What a user sees |
|---|---|---|---|---|
| A | 0 | #431 | **Done.** Characterization tests over O'Reilly and YouTube ingestion | Nothing |
| A | 1 | #432 | **Done.** The bundle format (one JSON Schema) and the one importer | Nothing |
| B | 2 | #435 | **Done (#469).** The SDK, the process protocol and runner; install a connector from a folder; a pasted link goes to the installed connector that claims it | Nothing |
| B | 3 | #434 | **Done (#470, luminary-connectors#1).** The YouTube connector, in `luminary-connectors`, writing a bundle; stage 0's YouTube tests become its conformance tests | Nothing yet |
| B | 3 | #433 | **Done (#471).** The O'Reilly connector, in the private repo, writing a bundle; existing O'Reilly documents keep their EPUB | Nothing (the maintainer's library) |
| B | 4 | #436 | **Done (#473).** Settings, inputs and the connect modal drawn from each connector's `describe`; `/oreilly/*` becomes `/connectors/{name}/*` | One generic connector UI |
| C | 5 | #437 | **Done (#474).** Installed from the catalogue in the bundled app; O'Reilly through the private connector re-imports from its stored bundle with the connector removed. A catalogue of `luminary-connectors`, and install into a per-connector environment, shown with its licence and the source's terms first. The private repo is never listed | Installable connectors |
| C | 6 | #467 | **Done.** The core drops its built-in O'Reilly and YouTube import, `yt-dlp` and `curl_cffi`; a link no installed connector claims says what to install | YouTube is a connector you install |
| C | 7 | #438 | **Done but the PyPI publish, which waits on the trusted publisher; #348's HTML book and Confluence are in the catalogue (#508).** Publish the SDK; conformance kit, template repo, review checklist, `docs/connectors.md`; #348 as the second reference connector in `luminary-connectors` (MediaWiki if #348 drops) | Open to contributors |
| D | 8 | #541 | 0.19.0. Protocol 2: a connector declares its source (URL, folder or account), lists items and fetches each; a `pages` media kind; `list` and the source kind provisional until #459 consumes them | Nothing yet |
| D | 9 | #542 | 0.19.0. SDK 0.2: shared bases (`UrlConnector`, `FolderConnector`), a polite HTTP client, HTML extraction, test fixtures, and a `luminary-connector` command that creates, runs and validates a connector without a backend checkout. Still standard library only | Authors start from a command, not a copied folder |
| D | 10 | #543 | 0.19.0. Both connector repos on one SDK version; the public repo carries the protocol, `CONTRIBUTING.md` and a first-connector guide; each refactored connector's bundle byte-identical to before | Nothing (the contract is proven by its own connectors) |

**Order.** Batch A landed, and #464 fixed #430 directly. Nothing leaves the core before the
catalogue can install its replacement, so #467 waits on #433, #434, #436 and #437, and no user
loses a working import. Batch B lands before 0.19.0 extracts `packages/ui`, or the O'Reilly
screens #467 deletes move into a package first. If Checkpoint C is otherwise ready, whatever is
left of the track moves to the start of 0.19.0 with its part of the exit gate, and the track never
holds the tag. Each batch ends with a manual pass ("Code quality to 1.0"), and Checkpoint C's own
manual pass installs the YouTube connector from the catalogue and ingests a link on a fresh machine.

**The hardware session waits on no borrowed laptop (decided 2026-10-20).** Each item closes on the
cheapest run that exercises its mechanism for real. What only consumer hardware would show is
named in Checkpoint C's release notes as not exercised (Checkpoint releases).

| Issue | The run that closes it |
|---|---|
| #156 | **Closed 2026-10-21.** A Linux `g4dn.xlarge` whose bundled Ollama ran under `LLAMA_ARG_FIT_TARGET=13000` (Ollama 0.32 ignores `OLLAMA_GPU_OVERHEAD`): 15 of 33 layers on the T4, reported as 58% of the model on the card and bannered. Three answers took 53-107 s split against 10.5-20.5 s whole. Not exercised: a consumer laptop's latency under a split |
| #155 | **Closed 2026-10-21 by #351.** Windows Server 2022 whose only route out was a Squid proxy, with a PAC script as the only proxy setting. The first run said "No internet connection" until #351; it now names the setting to change, the issue's alternative done-when. Resolving the PAC script automatically (`WinHttpGetProxyForUrl`) and WPAD are after 1.0 |
| #24 | `desktop-installers.yml` installs the Windows setup into a root as long as a 20-character username's. Linux is covered by the same job's `.deb` and AppImage installs and by the T4 first run (§2) |
| #99 | The same job renders, through the installed Linux build (WebKitGTK), a local page whose text only script writes |
| #162 | The bundled macOS app on this Mac. YouTube refuses cloud and CI addresses as bots, so Windows and Linux come from rc testers or are named as not exercised. #162 is not a `bug`, so it does not hold the tag |

Both AWS runs were made on 2026-10-21 for about US$1, profile `personal`, terminated in the same
session. #314 (built-in AMD and Intel graphics) moved to
0.21.0, because no cloud or CI machine has them to time.

Then Checkpoint C.

### 8. Components separated for mobile — 0.19.0

The desktop or server stays the authority; a phone is a paired client with a cache and an outbox.
There is no peer-to-peer merge in 1.0.

| Order | Issue | What | The decision that shapes it |
|---|---|---|---|
| 1 | #532 | **Done (#537).** A paired device reaches only routes that declare a scope it holds (`read`, `notes:write`, `reviews:write`); every other route is local-only; existing tokens narrowed on upgrade. User assets served sandboxed (I-79, I-80) | A device token could switch the engine to cloud with its own key, install a connector and push notes through git. Note delete stays local-only until deletes leave a tombstone (#450) |
| 2 | #447 | **Done (#536).** Every request and API URL goes through `lib/apiClient.ts`'s transport (base URL, headers, fetch); ESLint fails on `fetch` or `API_BASE` anywhere else | One place for the phone's token, native client and cache. Headers go only to the transport's own origin |
| 3 | #450 | **Done (#550).** A change feed: SQLite triggers write `change_log` in the writing transaction; cursor `(library_epoch, seq)`; deletes leave tombstones | Repo-level recording misses Core bulk statements. A timestamp cursor breaks on clock skew; a snapshot restore or space import replaces the database, so a changed epoch means resync |
| 4 | #451 | **Done (#554).** Idempotent writes (`Idempotency-Key`, one table for create, edit, delete and review) and a `rev` on notes; a stale edit gets 409 and the current row | Never last-writer-wins: the outbox (#455) turns a 409 into a conflict copy, so no user text is lost |
| 5 | #533 | **Done (#538).** A learning card graduates on Good; the step is stored between reviews | Before, every review rebuilt the card at step 0 |
| 6 | #453 | **Done (#557).** Every review appends an event holding what the scheduler produced; one baseline event per card on upgrade, nothing replayed | fsrs fuzzes intervals unseeded and many cards have state but no events, so replaying history would move due dates |
| 7 | #452 | **Done (#552).** A render-ready document over `GET /sections/{id}/content`, paged per section, with an ETag | Prose is never rebuilt from chunks (I-29) |
| 8 | #448, #449 | **Done (#556, #558); surface manifest v3 deferred past #454 (decided 2026-12-11): the phone reads without it.** api/domain/ui boundaries enforced by ESLint inside `frontend/`; a mobile Vite entry; surface manifest v3 with per-surface mode sets; a separate mobile Tauri crate; CI gates on an Android debug build | Extracting packages moved no code the phone needs before it exists. The desktop crate's supervisor and single-instance lock stay out of the mobile crate |
| 9 | #534 | **Done (#553, #558).** The shipped Rust crates are checked against the licence policy; MPL-2.0 allowed for unmodified crates | The mobile client is Apache-2.0 because it bundles no backend; the desktop builds stay AGPL-3.0 (PyMuPDF, ebooklib) |
| 10 | #535 | **Done (#609, #611, #613, #615, #616, #623, #624; 0.21.0).** Beyond loopback over Tailscale with a ts.net certificate, plain HTTP refused (I-87), media through short-lived signed URLs (I-89), QR pairing with the token in the phone's keychain | A webview cannot pin a self-signed certificate, and phones refuse cleartext HTTP |

**Beside it, the connector contract (#541–#543, §7 batch D).** It touches no mobile item and no
migration. Protocol 2 and SDK 0.2 ship now so authors can build on them; `list` and the source kind
stay provisional until 0.21.0's folder source (#459) is their first consumer.

Desktop-only code stays in `luminary-host` and `src-tauri`, as today.

### 9. Topic notes, then mobile reading and note capture — 0.21.0

**Topic notes land first (#173), because dictation on a phone turns every thought into a small
draft.** A topic note is written from several short notes: a summary, then one section per subtopic.
It is not a collection. A collection groups notes; a topic note is new content with a recorded source
for every section. It depends on nothing cloud or mobile, so it can ship before the client.

- **Merge once, then place.** The first merge builds the note. Later drafts go into the section they
  belong to, and existing text is not rewritten unless the user asks. Re-summarising on every
  addition rewords the last rewording until the user's own sentences are gone.
- **A draft inbox.** New notes arrive as drafts, each with a suggested topic and section by embedding
  distance. `clustering_service.py` proposes a new topic when loose drafts match none.
- **Preview, and keep the originals.** Nothing saves until the before/after preview is accepted.
  Source notes are archived, never deleted, and a merge can be undone. Links to a merged note resolve
  to its section.
- **Nothing lost, nothing invented** (`product-integrity.md`). Coverage is structural: a source note
  no section claims fails the merge, as `RefineDroppedContentError` does for a dropped image. The
  summary is checked against its source notes. Dictation fixes show as fixes.

**A Tauri 2 mobile client for reading and notes, the two things done away from a desk.** Ingest and
the models stay on the user's server or desktop. The phone talks to that server or to a paired
desktop, authenticates with 0.16.0's device token, and keeps a local cache of documents (#454) plus an
outbox for notes written offline (#455). The outbox drains through 0.19.0's idempotent writes, so a
retried note is never stored twice.

**The Ask track lands in 0.20.0, ahead of the mobile rung.** It touches retrieval and
the answer prompts, and the mobile rungs touch neither, so the two proceed in parallel. #322 is its
parent:

| Order | Issue | What |
|---|---|---|
| 1 | #440 | A multi-turn golden set for follow-ups. Nothing below can be judged without it |
| 2 | #441 | Retrieve on a standalone rewrite of every follow-up |
| 3 | #442 | Back-of-book indexes and back matter out of retrieval and citations |
| 4 | #443 | One rule for general knowledge in an answer: labelled, never cited, refused for a question Luminary suggested |
| 5 | #66 | Suggestions generated from chunk text, and dropped when retrieval cannot answer them |

### 10. Mobile review, capture, Anki import and the MCP server; Supernote last

**Anki import (#456).** Export already ships: `export_service.py` writes a `.apkg` through genanki for a
collection's deck. There is no import path. The hard part is not the file format. A Luminary card
carries `source_chunk_ids` and a per-card grounding verdict (I-34, I-35), and an imported card has no
passage in the library to point at. Decide what grounding means for a card whose source is elsewhere
(shown as ungrounded, bindable to a document later, or held in a separate lane) before writing a
parser, or the invariant quietly stops meaning anything. FSRS state is the second question: an Anki
deck carries SM-2 scheduling, and `fsrs` v6 state is not the same shape. Importing intervals naively
produces a schedule that looks continuous and is not.

**The capture extension (#457).** A library stays empty when filling it means opening the app and finding the
file. The backend is already HTTP, so an extension needs a POST rather than an architecture: one click
for a page, a PDF, a YouTube video, or a selection with its source. It pairs with 0.16.0's device auth.
It is also how a page only a signed-in browser can see gets in: a claude.ai doc loads inside an
iframe after sign-in, so the URL import refuses it (`remote_source._refuse_signed_in_only`), and the
extension, already signed in, imports it with one click (#367). Luminary never holds the claude.ai
credential. The extension imports through 0.18.0's bundle importer (§7), not a route of its own.

**Supernote notebooks, from the folder they sync to (#459, #544–#548; moved from 1.1.0 on
2026-11-23).** A notebook becomes a document (each page a section with its image beside the text,
a read-only mirror) and one draft note per page in #173's inbox.

| Order | Issue | What | Rule |
|---|---|---|---|
| 1 | #459 | A folder source: the host lists the folder, copies a file only once its size and time hold across two scans, and hashes the copy; a changed file reparses the same document; polled, paced by `llm_admission` (I-78); local-only routes | No symlink or path outside the root is read. A sync client's half-written or cloud-only placeholder file is never imported |
| 2 | #544 | A `pages` media kind: every page with an image is kept, and one under 50 characters is shown but not chunked | A blank or short page never vanishes |
| 3 | #545 | The Supernote connector, in `luminary-connectors`, reading `.note` through a vendored Apache-2.0 subset of supernotelib; the device's recognised text where the notebook has it | None of supernotelib's GPL or LGPL dependencies (potracer, svglib); a test fails on one. An unknown firmware fails loudly. Fixtures are notebooks the maintainer writes on purpose |
| 4 | #546 | Notes per page: an unedited imported note updates in place; an edited one is never touched, and the new text arrives as a linked draft | Needs #451's `rev` and #173's inbox |
| 5 | #547 | Pages without the device's text transcribed by the local vision model, off by default until an eval with human-transcribed goldens passes | A new invariant: text not taken from the source (the device's recognition included) is always shown marked and never counts as grounding evidence |
| 6 | #548 | Settings: add a folder source with the native picker, see sync status, confirm a re-sync that would move highlights | A paired device can neither add a source nor read a folder path (I-79) |

Supernote's own cloud API is not used: it is unofficial and its terms are unread. Private Cloud (a
server-local folder) and Browse & Access (the device's LAN server) are 1.1.0 candidates.

**Not on this rung.** A Zotero connector (#460, a contributor connector once #438 publishes the
contract) is a 1.1.0 candidate. Markdown export shaped for Obsidian already
exists (`export_service.py`, `[[id|text]]` links become `[[title]]`). Whether a real Obsidian vault
opens it cleanly has not been checked.

**The MCP server is read-only, off by default and scoped to collections the user picks** (#349).
An outside model writes the answer, so none of our grounding checks run; every result leaves the
machine to that model's provider; imported pages are untrusted text handed to an agent with shell
tools; and the backend leaves CSRF open, so it is a stdio adapter with a token rather than a new
HTTP listener. No write tools: notes or cards from an outside model would pollute the learner record.
It follows 0.18.0 because #348 decides how imported pages are marked as untrusted, and the server
hands those pages out.

**Card review on mobile (#458, #712; done, 0.23.0).** It rides 0.19.0's append-only review log
(#453), so a review made offline merges without discarding one made on the desktop. The phone lists
study by shelf (each collection, each book, and the cards made from notes) and saves the cards of
the first six shelves it lists at each sync, so a library crowded with test documents is studied one
shelf at a time, and any shelf can be hidden on the phone (#712). It keeps each review with the time
it was made. A review the card's log has moved past is placed at that time and the log replayed from
the card's last change that was not a review, fuzz off, so the card ends where the reviews in the
order made take it, and a `merge` row records the result. The phone files its reviews under one
study session of mode `phone` per sitting, so streaks and accuracy count them on the day they were
made. Not on the phone: making or editing cards, Teach-back (planned as #713), quizzes and stats.

The enhancements that were parked on this rung moved by what decides them: figure-caption quality
(#124) to 0.23.0, where it was measured; PDF math as LaTeX (#137), nugget recall (#121), parent-document retrieval (#25) and
the Hub's last items (#103) to the 1.1.0 candidates.

### 11. Pedagogy measured — 0.22.0

**Luminary measures retention and has never used it to judge itself.** Every study feature so far
passed a check on its output (grounding, a judge, a gate); none was shown to make the learner
remember more. The research on AI in learning points the same way: AI raises performance without
raising learning, general-purpose chat did worst, and designs that make the learner attempt first
beat open access. The plan is `pedagogy-plan.md`.

| Order | Issue | Item | Course it sets |
|---|---|---|---|
| P1 | #627 | Retention at delay per section, and a within-learner comparison with a stored random arm | The only evidence any item below may quote |
| P2 | #628 | A chapter pretest from grounded cards, writing nothing to FSRS | Errorful generation before reading; the first new use of the card bank |
| P3 | #629 | Attempt first in the reader's Ask, the answer one tap away | Replaces the keyword-triggered Socratic intent |
| P4 | #630 | Free-recall quiz items graded against the passage | Stops the multiple-choice distractor track (`quiz.md`: the wrong option is the wall); MCQ stays Cloud-only |

**The Bloom's ladder (decided 2026-12-26; no issue yet).** Bloom's levels exist in part:
`bloom_level` on a card, derived from its type by `flashcard_prompts.bloom_from`; a 1.5× mastery
weight from level 4 (`document_list_repo._BLOOM_WEIGHT`); a per-section coverage audit
(`flashcard_audit.py`); and suggestion depth (`routers/chat_meta.py`). On the maintainer's two
libraries (2026-12-26), 38 of 554 cards carry a level and none is at 6: unit-first cards
(then the default) set none, and the notes writer that replaced them (`FLASHCARD_WRITER`, #330)
sets none either, so the weight and the audit see 7% of the deck. The ladder makes the levels the order of Study.

| Level | Activity | State |
|---|---|---|
| Remember | Recall cards, the chapter pretest (#628) | Shipped |
| Understand | Teach-back, free-recall quiz items (#630) | Shipped |
| Apply | A new problem or case from the section, technical material first | To build |
| Analyze | Comparing two sections or documents | To build; cut first |
| Evaluate, Create | — | Not in 1.0: no local grader passes a gate for them, and they have no source sentence to ground against (I-34, I-35) |

- Every card carries a level derived from its activity type. A model never names a level and never
  assigns one: asked for "level 5 (Evaluate)", a small model copied the register and suggested
  questions became exam prose (CHANGELOG, "The suggested questions read like questions again").
- A section's next level opens once the level below is retained at delay, as P1 defines it.
- Retention at delay measures Remember only. The ladder is judged by a delayed transfer check, an
  Apply item a day later graded by the teach-back grader, against a no-ladder arm; a no-go is
  allowed.

**Not on this rung.** The learner model's stage 1 (`learner-model-plan.md`) waits for P1, which
supplies the measured read it needs and the comparison that would show whether it helps.

### 12. Models measured: languages, the reranker, figures — 0.24.0 released; the embedder in January 2027

**Moved from 0.23.0 (decided 2026-12-29).** Figures (#124) and languages (#444) were measured and shipped in
0.23.0. The embedder (#445) and the reranker (#446) are screened and decided on a host with Hugging
Face access, with `evals/compare_embedders.py` and `evals/compare_rerankers.py` (RUNBOOK 3c).

**Decided in 0.24.0 (2026-12-31).** Each arm ran retrieval through the app's own search, on a
library it ingested itself, over the 12 eval sets whose sources are in `DATA/` (`legal`, `play`
and `study` are not on the dev host).

| Decision | Outcome | Evidence |
|---|---|---|
| Reranker (#446) | bge-reranker-v2-m3 as a choice, MiniLM-L-12 stays the default | HR@5 up on 9 of 12 sets and down on none (French Alice 0.650 to 0.800, The Odyssey 0.550 to 0.675, Frankenstein 0.475 to 0.600); 2 to 3 s a search against 0.2 s on the dev host. The screens agreed (two runs over saved candidate lists). The confidence gate's threshold is per model: 0 for MiniLM, -3.0 for bge, whose raw logits sit lower (I-73) |
| Embedder (#445) | Built as a setting; the swap is decided in January 2027 | bge-m3's dense-only screen gained 10 to 17.5 points of HR@5 and embedded about 12 times slower. A screen of the embedding alone is not the shipped pipeline, so the decision is `make eval` before and after on a re-embedded copy, with ingest time and RAM on a CPU-only host and the four bge-tuned thresholds re-derived |
| English stemming | No-go | Porter against unicode61 on the shipped search: HR@5 unchanged on Alice (0.775), The Time Machine (0.650) and The Odyssey (0.525); MRR equal or 0.013 lower. Other languages are #725 and #726 |

Frankenstein reads under its HR@5 floor on the default funnel on 0.23.0 and 0.24.0 alike (#736).

**One rung decides every model and index change before 1.0, from measurements.** The component
review's February re-check (#377, a routine on 2027-02-01) supplies the candidates. Every change that
rewrites vectors ships in **one** re-embed through the rail (#445). No decision here is made without
its own numbers, and a no-go is an allowed outcome for each.

| Decision | Issue | What decides it |
|---|---|---|
| Languages | #444 | Non-English degradation on today's stack, measured before any swap |
| Embedder, plus heading-prefixed chunks (#322 row 3) | #445 | `make eval` before and after on one corpus; ingest time and RAM on a CPU-only host; every bge-tuned threshold re-derived |
| Reranker (#322 row 2) | #446 | HR@5 and MRR on the goldens and #440, latency on a slow host; the confidence gate's threshold re-derived (I-73) |
| Vision model on 16GB hosts | #124 | Expected terms present in captions, per model |

**Measure first.** Embeddings are `BAAI/bge-small-en-v1.5`, 384-dim and English-only, and every stored
chunk, note, image and concept vector lives in that space. GLiNER is already multilingual
(`gliner_multi_pii-v1`), so entity extraction survives a move and retrieval does not. Nobody has
measured how far the current stack degrades on non-English text; that number decides the rung.

**A swap ships only through 0.17.0's rail.** A no-go is an allowed outcome and moves the swap to 1.1.

**Candidate: EmbeddingGemma 2**, evaluated once 0.17.0's rail ships. It replaces the embedder only;
it generates no text, so it is no substitute for the chat model. It is multilingual, takes 8K tokens
against bge-small's 512, and embeds images and audio in the same space as text. It is ~270M
text parameters against bge-small's ~33M, and its 768 dims truncate to 512/256/128, never 384.
The decision needs:

- `make eval` on both embedders over one corpus (recall@50, HR@5, MRR), plus a non-English set.
- Ingestion time per document and resident RAM, on a CPU-only host as well as Apple Silicon.
- Every bge-small-tuned similarity threshold re-derived from bracketing cases, not carried over:
  `note_search.py`, `concept_nodes/_shared.py`, `build_hierarchy.py`, `tag_normalizer.py`.

For English-only quality the reranker is the larger lever: the funnel loses relevant chunks between
recall@50 and HR@5 (`retrieval-funnel.md`).
Interface localisation is separate, seamed and unbuilt: every surface in `surface-manifest.json`
carries `labels: {"en": ...}`.

**Encoders.** fp32 ONNX Runtime for the encoders is a size change rather than a speed one: the same
weights at fp32 measured cosine >= 0.99999982 against the shipped embedder with identical top-10
retrieval, so it is not a re-embed. **A quantized ONNX encoder is**, and stays behind I-9 and the rail.
Replacing only some of `optimum`, `sentence-transformers` and `gliner` *increases* the bundle, since
each declares torch unconditionally, so a port replaces all three. The encoders are not the latency
bottleneck: a slow host's ~121s question is the 4B model at ~6 tok/s, served by Ollama. For an
accelerated encoder, `onnxruntime-directml` is the broadest Windows execution provider (NVIDIA, AMD,
Intel Arc and Intel NPUs through one wheel), but it publishes `win_amd64` only, so a Snapdragon NPU
needs a different provider.

### 13. The release — 1.0.0-rc, then 1.0.0

The candidate is Checkpoint E: the checkpoint gate, plus zero open `bug` issues, plus every rung's exit
gate green together on one build. 1.0.0 is that build with no new features.

### Bugs to 1.0

- **One GitHub milestone per rung** (`0.13.x` to `0.24.0`, then `1.0.0`; `1.1.0` after the
  release). Every open issue carries one; the table above is the mapping.
- **A new bug is triaged when filed** to the current rung or the next one.
- **A checkpoint is not tagged while a `bug` issue is milestoned to its phase or an earlier one.**
- **A defect found while writing this file becomes an issue**, and the prose keeps only its link
  (see "Adding to this file").
- Each rung's row lists its issues, and an issue appears on exactly one row.

### Code quality to 1.0

**Debt is paid down along the ladder, not in a phase of its own.** Each rung's first PR refactors
what that rung is about to change, with no behaviour change, `make ci` green before and after, and
existing tests as the net (characterization tests first where they are thin). Nothing is split for
size alone. **Work lands in batches of a few PRs, and each batch stops for a manual test
pass** on the app before the next one starts: the suite cannot see what a refactor did to a
screen, and a regression found after five more PRs is five times harder to place. **Ratchets** stop new debt landing meanwhile: `backend/tools/quality_ratchet.py` lists today's
offenders in `quality_baseline.json`, and `make ci` fails on a new one or on a fixed one left in
the list (`--prune` drops those), so the baseline only shrinks, as `KNOWN_VIOLATIONS` did in
`layer_linter.py`. `npm run knip` holds unused files, exports and dependencies at 0.
`frontend/scripts/check-design-tokens.mjs` does the same for styling outside the token layer
(`design-baseline.json`). On 2026-11-26 the baseline held 2,159 raw palette classes, 91 hex
colours, 331 arbitrary font sizes, 11 arbitrary spacing values, 44 off-scale radii, 74 surface
shadows and 743 hand-styled buttons. `make ui-snapshots` captures every surface in light and dark
at 1280 and 390 px with a keyboard focus pass, for the before/after review each styling change
needs. **Open:** below desktop width the labelled rail keeps its column and Library is cut off.

The first five rows measured 2026-10-22 on `master` (`574841c7`), the rest 2026-09-27 (`5e8cb41e`). Each release publishes its own numbers, measured at the tag, in its GitHub release notes (by hand for 0.14.0; generated by `release.yml` from 0.15.0, #189). The targets follow the usual external bars: McCabe's
10 per function (NIST SP 500-235), and the SonarQube default quality gate (maintainability A,
duplication ≤ 3%, coverage ≥ 80% on new code).

| Metric | Tool | Now | 1.0 target |
|---|---|---|---|
| Functions over 120 lines | `ast` | 36 (was 57) | 0. Exempt: `db_init.create_all_tables` (787, frozen by I-23) |
| Cyclomatic complexity over 20 | `radon cc` | 44 (was 58; worst: `synthesize_node` 71, `flashcard_generators.generate` 59, `parser._parse_pdf` 54) | 0 |
| Cyclomatic complexity over 10 | `radon cc` | 208 of 2,933 (7.1%; was 10.9%) | under 5% |
| Maintainability index below A | `radon mi` | 4 files: `routers/documents.py`, `routers/evals.py`, `flashcard_generators.py`, `parser.py` (was 6) | 0 |
| SQL outside `repos/` | `grep` for `select(` and `session.execute` | 0 in `app/` outside `repos/` (was 310 in routers and 629 in the rest); the ratchet holds it at 0 | Met |
| Duplicated lines | `jscpd`, 8-line clones | 1.11% (96 clones) | ≤ 3%, held |
| Dead Python | `vulture` ≥ 80% confidence, plus unreferenced symbols | 8 unused imports/variables, ~11 unused functions/classes | 0 |
| Dead TypeScript | `knip` (`frontend/knip.json`) | 0 unused files, exports or dependencies (was 12, 29 and 1); 115 unused exported types | 0 files, 0 dependencies |
| Test coverage | `pytest --cov`, `vitest --coverage` | backend 77.26% of statements; frontend 15.97% of lines (16.33 statements, 13.9 branches). Both floors are in `make ci` | Floors only rise; ≥ 80% on changed lines |
| Quarantined / skipped tests | markers | 0 `unstable` and 0 GitHub-only skips (was 23 and 5); the ratchet fails on either. The remaining `skipif`s name a platform, tool or corpus | 0 `unstable`; every `skip` names what re-enables it |

**Tests, evals and smoke are code, and carry debt too.** Test code (84,366 lines in 350 files) now
outweighs the app (~80,000). There are 132 locally defined DB fixtures (#50 counted 111).
Smoke is 158 scripts, and every one calls the server: the 19 that never did (in-process `app.`
imports, eval-harness unit checks, source greps) are now `test_eval_harness_wiring.py` and
`test_prompt_and_config_contracts.py`, or were deleted where pytest already covered them.
Eval runners are 12 scripts and 7,977
lines with their own copies of manifest, search and history plumbing.

| Rung | Refactor, as the rung's first PR |
|---|---|
| 0.14 | **Done.** The ratchets above run in `make ci`, coverage floors included (#177, #182). `qa.stream_answer` moved to `runtime/qa_stream.py` and `KNOWN_VIOLATIONS` is empty (#181). One shared DB fixture replaces 96 copies (#180). The 19 smoke scripts that never called the server are pytest tests or deleted (#179) |
| 0.15 | **Done.** `summarizer.py` split into `summary_prompts.py` and `summary_assembly.py` (both pure), `repos/summary_repo.py` and `library_summary.py`; `sql_outside_repos` for it went from 22 to 0. `content_type` readers go through `DocumentProfile.of`, starting with flashcard generation, and the ratchet counts the rest (234 references in 33 files) so none is added. Eval runners read `/search` order through `evals/lib/search.py`, beside the shared manifest and history |
| 0.16–0.17 | Repos extracted from `routers/study.py` (103 queries) and `routers/documents.py` (42), then from the services with the most direct SQL, so each store is opened in one place before the library root lands (#388). `get_collection_study_dashboard` and `list_documents` are split on the way. The 53 `DATA_DIR` joins go through the path resolver. **`routers/study.py` done:** 109 statements to 0 and off the maintainability list; the due queue, collection dashboard and teach-back pipeline are services (`study_queue.py`, `collection_dashboard.py`, `teachback_service.py`) over repos (#244 and the teach-back PR). **Every router done:** `routers/documents.py` 43 to 0, with the library list query in `repos/document_list_repo.py`, and the other 14 routers 150 to 0 in total, over new `home_repo`, `enrichment_repo`, `concept_repo`, `eval_repo` and `suggestion_repo`. **Path resolver done:** every `DATA_DIR` join goes through `app/storage.py` (`library_root` or `machine_root`, both `DATA_DIR` today), held by `tests/test_storage_roots.py`. **Services, five batches:** every service but `retriever` and `retriever_strategies`, which wait for the retrieval-change gate; statements outside repos 629 to 79, the rest in the chat runtime, the ingestion and concept workflows, and scripts. **The rest done in 0.17.0's batch 1:** the retrieval services over `repos/retrieval_repo.py`, the chat runtime, the ingestion and concept workflows, scripts and `main.py`, 79 to 0 (#337 to #339) |
| 0.18 | `main.lifespan` (300 lines) becomes named startup phases |
| 0.19 | **Done:** `fetch` onto `apiClient` (#447). Then the api/domain/ui boundaries enforced by ESLint inside `frontend/` (#448); splitting `DocumentReader` (2,095 lines), `PDFViewer`, `Notes` and `ChatConversation` is done only for what the mobile entry consumes, the rest recorded against this ratchet |
| 1.0-rc | Every target above met, or its exemption stated here with the reason |

## Deferred — decided, not scheduled

- **Sync through storage the user controls** (iCloud Drive, OneDrive, Dropbox, Google Drive) —
  after 1.0; in 1.0 the phone syncs through the user's server. The live stores cannot be what syncs:
  SQLite with WAL and LanceDB are both mid-write-sensitive, and a daemon copying a `-wal` or a
  LanceDB directory mid-write produces a corrupt library on the other machine. What syncs is 0.17.0's
  snapshot format, with the live stores rebuilt from it. Two machines that both studied offline have
  divergent FSRS state, and last-writer-wins silently discards a review session.
  **Built, one way only:** named libraries ("spaces" in the app) switched from the sidebar, and moving one as an archive
  through a sync service's folder (`routers/libraries.py`, `services/sync_folders.py`,
  `tests/test_libraries.py`). An import is a new library; nothing merges two copies.
- **Hosted multi-tenant, the paid tier** — after 1.0. 0.17.0 builds the seams it needs; fairness
  across tenants, billing and a tenancy UI are its own work.
- **The learner model** — `learner-model-plan.md`. Lumen reads the measured record (retention,
  misconceptions, reading, questions) per section and uses it in Ask; the learner sees and
  corrects every belief. Stage 0 rides on #441/#440 (0.20.0); stage 1 waits for 0.22.0's
  retention comparison (#627); stages 1–2 are 1.1.0 unless they displace planned work; inferred
  observations are never before 1.0.

- **A serving width of 4, for a machine that asks for it.** Every install path sizes
  `OLLAMA_NUM_PARALLEL` from physical RAM and caps the automatic value at 2 (I-31): `performance`
  is reachable from RAM now, so a 4 keyed to that profile would hand every 32GB machine a width
  the measured table never reached — it stops at two callers, 97.7 tok/s. Four is still reachable
  by writing `OLLAMA_NUM_PARALLEL=4` into `.env`. What does not exist is the path that tells a
  profile a human chose from one sized from RAM: `memory_profile.profile_is_explicit()` answers it
  for the backend and no installer reads it, so an explicit `LUMINARY_PROFILE=performance` cannot
  re-enable 4 on its own. Worth building only together with a measurement at four slots, which
  nobody has taken.

## Abandoned — do not restore

Each of these was built, evaluated, and removed. They are listed so the next reader proposes
something else.

- **Universe / goal-driven knowledge model** — removed 2026-06-23. Zero references survive in
  `frontend/src/pages` or `backend/app/routers`. Do not restore the Universe lens, the Goals
  **nav tab**, or the `curriculum` router/service/models. A `goals` router does survive as a data
  source for the Hub surface; that is not the abandoned feature.
- **The three-tier `public | labs | dev` vocabulary** — replaced by one env knob,
  `LUMINARY_MODE=full|public`, declared per surface in `surface-manifest.json` (v2). The labs
  drawer, tiered-install and Phase 3 specs described the superseded design and were deleted.
- **`passes=true` and a reviewer gate** — named by I-13/I-14 for months; neither ever existed in
  the repo. The gates are `make ci` and `make smoke`. A gate name with nothing behind it is worse
  than no gate, because a claim to have satisfied it cannot be checked.
- **Routing embedding, reranking or entity extraction to a cloud provider** — rejected 2026-09-10,
  proposed as the way to make legacy CPU laptops usable. Two disqualifying facts. A hosted embedder
  is a different vector space, so it is a full re-embed behind I-21's rail and a migration rather
  than a setting (I-9); `llm_routing.routing_report` reports indexing as fixed-local for that reason.
  And it inverts the claim the product sells: today one question and its packed passages leave the
  machine, while this puts every chunk of every document — and, for extraction, whole document text —
  on the wire. Synthesis is routable; the index is not. BYOK for **generation** on a host that cannot
  run a model is the supported answer and ships in 0.13.0.
- **Telling the chapter card writer to copy the evidence's words** — rejected 2026-10-06. About
  40% of chapter card replies fail "answer in no sentence", so it was tried to cut wasted calls.
  Over two blind runs of 12 units on qwen3.5:4b it cut calls per kept card 2.35 -> 1.82 and
  2.23 -> 1.69 and raised core coverage 0.48 -> 0.58 and 0.50 -> 0.60, but sound cards fell 0.81 -> 0.76
  and 0.89 -> 0.78 (unsound cards 20 -> 33, 12 -> 31). It also makes the coverage check pass by
  construction: copied words satisfy a lexical gate whether or not they answer the question. Fewer
  wasted calls must come from asking fewer unanswerable questions, not from the answer's wording.
- **LLM-extracted prerequisite edges, "Where to start" and `/study/path`** — removed 2026-10-09
  (#227). The extractor was registered but never enqueued. Enqueued, it returned `[]` on 50 of 50
  section summaries of a technical book on qwen3.5:4b, while a control prompt on the same model
  answered. A redesign that required a verbatim quote per pair gave 46 pairs over 30 sections,
  42 with the quote found, but most were not prerequisites ("amazon s3 -> employee table"). A
  quote proves the sentence exists, not the dependency, so nothing structural could reject
  them. Restoring it needs a check on the dependency itself, measured on a hand-graded sample.
  The ingestion-time marker edges ("X requires Y", `prerequisite_detector.py`) are kept.
- **Two Ollama services** — rejected on a single-GPU/8GB machine. See I-31: enrichment cost is
  call count, not concurrency, so the lever is fewer calls, never more parallelism.

## Adding to this file

An entry is warranted when a **feature** is decided but not done, or rejected and likely to be
re-proposed. When one ships, delete its entry and add a row to Shipped naming the doc that now
carries the contract.

**A bug is an issue, not a roadmap item** — that rule was already here, and this file drifted
from it anyway. The tell is an entry that names a `file:line` and a symptom rather than a
capability: that is a defect with good evidence, and the evidence belongs in the tracker where
someone can close it. If an entry could be titled "X is broken", it is an issue.
