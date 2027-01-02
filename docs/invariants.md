---
description: Luminary hard invariants. Each was learned from a real incident; each names the gate that enforces it.
---

# Luminary Invariants

Each entry is a rule no one would derive from the code, the mechanism behind it, and the test that
fails CI when it is broken. The incident that taught it is in git history. Coding conventions live in
`docs/patterns.md`; process rules in `CLAUDE.md`. Numbers are permanent: retired ones are listed at
the end with where they went.

## Async / Concurrency

**I-2. Wrap every synchronous LanceDB call, and any long CPU call, in `asyncio.to_thread`.**
One worker serves every request, and in `public` mode the SPA's route chunks too, so a blocking call
stalls the whole app (a 23MB PDF parsed inline froze the loop for 44.9s). The graph is async SQLite
and needs no wrap. `chunk`, `entity_extract` and `transcribe` are still inline.
`tests/test_async_store_calls.py` ratchets the count.

**I-40. Shutdown time is decided by the work inside the loop's default executor, not by the tasks awaiting it.**
`asyncio.Runner.close()` joins the default executor for up to 300s, and every `to_thread` runs there,
so task-draining fixes never bound a quit. `lifespan` ends in `_release_default_executor` (20s join,
then detach); unbounded, the desktop supervisor SIGKILLs a mid-write thread. Fixtures bound the join at 30s (`tests/conftest.py`, `tests/task_drain.py`).
`tests/test_quit_is_bounded.py` and `tests/test_testclient_teardown_is_bounded.py` fail CI otherwise.
The recurring `test_e2e_upload` timeout is a different class (aiosqlite workers waiting on a dead
loop's future): a green run is not evidence there.

**I-65. A streaming response stops at its generator's next yield on disconnect, never mid-await.**
Uvicorn reports ASGI spec 2.3, so Starlette's `StreamingResponse` cancels the stream wherever it is.
Cancelled mid-query, SQLAlchemy discards the connection from the cancelled task, the discard is
cancelled too, and the connection is stranded until the GC terminates it (holding SQLite's write
lock if it was writing). Every route streams through `app/streaming.py`; the cost is the work up to
the next yield. `tests/test_streaming.py` fails CI otherwise.

## SQLite

**I-23. Schema changes are Alembic revisions; the `ALTER TABLE` list in `db_init.py` is frozen.**
`make db-revision` autogenerates against a throwaway database; against a long-lived one it emits
`drop_table()` for real user tables. `tests/test_schema_drift.py` builds its database by running the
migrations: built from `models.py`, it agreed with itself and passed with a revision deleted.

**I-69. A column leaves a table that others reference by `ALTER TABLE … DROP COLUMN`, never batch mode.**
Batch mode copies the table, drops the original and renames the copy. The app's connection has
foreign keys on, so that drop is a delete: on a copy of the dev library, rebuilding `documents`
took 2,296 of 2,587 cards with it. SQLite drops an unindexed, unkeyed column in place since 3.35.
`tests/test_drop_content_type_migration.py` fails CI if an upgrade loses a card.

## Answers, citations and headings

**I-33. A citation excerpt is a quote the grounding contains. Nothing invents one.**
The model never reproduces source text: `pack_context_indexed` labels passages `[S<n>]`, the model
cites `{"source":"S1"}`, and `_resolve_marker_citations` fills the excerpt from that chunk. Marker
numbers come from the packer, because dedup and budget decide which chunks reach the prompt.
`_excerpt_from_chunk` picks the span by overlap with the answer (a head cut scored 0.57 against 0.87).
A free-text excerpt must match 8 contiguous normalised tokens of the grounding. Asking the model to
copy verbatim instead made it stop citing. `tests/test_qa.py` and `tests/test_context_packer.py` guard it.

**I-41. A citation owns the arrival scroll alone, and a scroll inside a `scroll-smooth` container reaches its target only with `behavior: "instant"`.**
Section-heading scrolls in `DocumentReader` and `ReadView` stand down when citation words are
present. Tailwind's `scroll-smooth` overrides `behavior: "auto"`, and sections mount lazily, so the
scroll repeats until it stops moving (`lib/citation/settleIntoView`, `settleIntoView.test.ts`).
`make verify-citation` is the gate, because the unit suite passed twice while the app showed nothing.

**I-29. The reader never reconstructs prose from retrieval chunks.**
Chunks cut mid-sentence and overlap, so joining them fabricates breaks and duplicates seams. Reading
text is `sections.body`; `GET /sections/{id}/content` reports `content_source` (`body` | `preview` |
`chunks`) so a degraded tier is visible. `tests/test_section_content_reader.py` guards it.

**I-30. A heading is a label the source authored. Nothing invents one.**
An empty heading means the source gave none; only the contents panel derives a label
(`sectionTitle()`). Empty-bodied sections are dropped. `tests/test_universal_parser.py` and
`sectionTitle.test.ts` fail CI if a heading is invented.

**I-90. A Markdown file's headings divide it, and its fenced blocks reach the reader as written.**
Structure is otherwise inferred from line shape, and a quiz of twenty numbered questions counts up
more regularly than headings do: it won, and cut the document at its list items. So three or more
authored headings win outright, read from the whole file. A section body is source lines, never text
rebuilt from parsed inline tokens, which hold no fence, list marker or table rule: that rebuild
dropped every Mermaid diagram from a file with fewer headings. Lines inside a fence are not scrape
furniture however often they recur. `tests/test_markdown_import.py` fails CI on any of the three.

**I-67. Injected HTML is one `{__html}` object per string, never an object literal in JSX.**
React 19 compares `dangerouslySetInnerHTML` by identity and assigns `innerHTML` whenever the object
is new, so an inline literal re-parses the markup on every render: the EPUB reader rewrote a 4.5 MB
chapter each time the block on screen changed, wiping the bookmark marker and any selection. Build
it with `useMemo` keyed on the string. ESLint's `NO_INLINE_INNER_HTML` fails `make lint`, and
`make verify-epub-place` fails if scrolling rewrites the chapter.

## Chat routing

**I-25. Scope decides WHERE to look, never WHAT was asked.**
A node that cannot serve its intent returns `{"intent": "factual"}` and falls through to
`search_node`, never a placeholder.

**I-26. The LLM intent classifier picks a retrieval strategy, never an interactive mode.**
`teach_back`, `notes` and `notes_gap` are right only when the phrasing asks for them, and
`classify_intent_heuristic` catches that at 0.95 without the LLM, so a mode the LLM names is a
misfire. `_llm_classify_fallback` chooses from `_LLM_SELECTABLE_INTENTS`; anything else is `factual`.
A new mode needs keywords, not a looser whitelist.

**I-55. Every retrieval call inside the chat graph matches `search_node`'s depth and rerank setting.**
`HybridRetriever.retrieve()` defaults `rerank=False`, so a copied call site copies the omission: a
`graph_node` supplement at half depth, unreranked, answered "not covered" to a question whose answer
was a heading. Every caller reads `get_rerank_enabled`. `test_chat_graph_nodes.py` fails CI if a
chat-graph retrieval stops reading it, shrinks `k`, or the entity regex returns to single words.

**I-53. A provider and a model are stored apart and spent together, so choosing a provider without a model routes to another provider's model.**
A provider change carries that provider's default model (`cloud_models.PROVIDER_DEFAULT_MODEL`, the
head of its curated list), and Settings swaps the model field on the same click; re-sending the
stored provider is not a change, and a model named in the same PATCH wins. `test_settings.py` fails
CI if an offered provider resolves outside its own family.

**I-73. A relevance judgment reads `ScoredChunk.rerank_score`, never `score`.**
`score` only orders. RRF is a function of rank alone, and rerank rescales its pool to [0, 1], so the
best chunk scores 1.0 whatever it says: a gate on `score` read "high" for "zxqv plorbinate the
flumox". `rerank_score` is the cross-encoder's raw logit, forced by `activation_fn=Identity` because
a model whose config names no activation gets a Sigmoid, and every score in (0, 1) clears 0. Each
reranker has its own threshold (`rerank_choice.RELEVANT_LOGIT`), read for the model that scored:
MiniLM's 0 would read half of bge-reranker-v2-m3's answerable questions as low. Without a logit the
gate reads `unknown`, never `high`. `test_retrieval_confidence.py` fails CI if the gate reads `score`
or the logit is dropped before `synthesize_node`.

## Local models

**I-9. Notes, chunks and concepts share one embedding space, whose dimension is a stored property of the corpus, not a setting.**
Every schema declares `EMBEDDING_DIM`, the width of the embedder `settings.EMBEDDER` names
(`model_prefetch.EMBEDDERS`; bge-small, 384, by default). Replacing the embedder is a full re-embed
(`app.scripts.reembed`). The check is against the embedder, never a declaration: a wrong constant
made every note upsert fail while its guard compared against the same constant. A table of another
width is recreated only when it is empty; one holding rows is refused with a `Conflict` naming the
re-embed, never dropped. `tests/test_vector_space_dimension.py` and `tests/test_reindex.py` guard
it; `ReindexService.reindex_notes` backfills.

**I-57. A running app never downloads model weights; only an explicit provisioning step does.**
Loaders are cache-only and raise `ModelNotDownloaded`; weights come from setup (`model_prefetch`) or a
component install. `local_files_only=True` is not cache-only for GLiNER, whose tokenizer calls the hub
unless forced offline (`offline_model_load`), and its tokenizer comes from the repo named in
`gliner_config.json`, which setup must fetch. A load during setup's download of that model waits for
it even when the snapshot folder is not empty: the hub writes config and tokenizer before the
weights, so a first ingest once read a folder with no weights. `tests/test_no_runtime_download.py`
guards it.

**I-58. A running app contacts a third party only for something the user asked for, or with web access enabled.**
Link checks go through `reference_validator.link_checks_enabled()`, off while `WEB_SEARCH_PROVIDER`
is `none`. Fetching a URL the user submitted is asked for.
`tests/test_reference_validator.py::test_no_link_check_without_web_access` and
`tests/test_reference_enricher.py::test_no_http_calls_when_provider_none` guard it.

**I-27. One context window per loaded model, resolved from the model and never from the call site.**
Ollama reloads the runner when `num_ctx` changes, so per-site windows reloaded the model twice per
turn. `model_registry.context_window_for(model_id)` alone decides, and nothing outside `config.py` and
`model_registry.py` reads `OLLAMA_NUM_CTX`. The window must fit the largest
prompt, and every serving slot costs a full window of KV cache (I-31). `resident_bytes` is measured
at `MEASURED_AT_NUM_CTX`: re-measure with `scripts/model_footprint.py`, never edit it.
`tests/test_single_local_context_window.py` guards it.

**I-31. Concurrency comes from the runtime's serving width, and inference cost is call count, not concurrency.**
`OLLAMA_NUM_PARALLEL` is the width; a wider app semaphore only moves the wait into Ollama's queue,
against the caller's timeout. Admission caps background calls at the width and admits in arrival
order; `awaited()` puts a background-routed call someone is waiting on first (`background=True`
decides routing, not priority). Every install path sizes the width from physical RAM (`>= 24 -> 2,
else 1`), and `supervisor.rs` passes the same number to both processes. Reach for fewer calls before
more width. `test_installer_models.py`, `test_background_yields_the_slot_to_a_waiting_question.py`
and `test_llm_admission.py` guard it.

**I-37. A model load is billed to whichever call provokes it, so a slow call is not evidence about the component that reported it.**
LiteLLM does not surface Ollama's `load_duration`. Residency is a measured property of the host:
`warmup._warm_llm` times the first generation, and `model_keepwarm` holds the model only where a load
is expensive. `tests/test_model_stays_resident_where_a_reload_is_expensive.py` guards it.

**I-39. A model's residency is what the runtime reports, never a process RSS, and every site that sizes the machine reads the same band.**
On unified memory RSS and Ollama's `/api/ps` disagree by design. `MAX_RESIDENT` is a permission;
`fits_together` is the budget. `supervisor.rs` is a sizing site no Python test sees.
`test_vision_role_resolution.py` and
`test_installer_models.py::test_the_desktop_shell_agrees_about_the_residency_band` guard it.

**I-28. A generation prompt states the shape of what it wants, never the name of a taxonomy.**
What a label like "Bloom level 5" means depends on the model, so the prompt changes meaning across
models invisibly. Prior questions reach prompts as bare topic words (`_history_topics`), never
verbatim exemplars. `tests/test_suggestions.py` guards it; `flashcard_prompts.py` still names L1-L6.

**I-43. Adding a free-text field to a JSON prompt changes its parse rate; prose asked for after numbers breaks a local model's quoting.**
A trailing comment field dropped teach-back parsing from 14/16 to 4/16 on paired servers while
parsing 12/12 in isolation. Numbers go after prose. No free-text field joins
`_TEACHBACK_USER_TMPL` without re-running the parse-rate arm at scale.

**I-78. Quiet background work runs one unattended call at a time, with nothing else in flight, and exempts no unattended job.**
Fans follow sustained power. Resting as long as a call ran halves it only for one stream: a rest
that ends releases every waiter together, so a two-slot runtime ran them in pairs, and an exempt
job filled the other slot. One 31-page PDF held the GPU 96% busy for 9 minutes with Quiet on.
Waiters keep tickets through the rest; `ahead()` orders a new book's first chapters first.
A job is marked where its task is made: an import dispatches its own, and a mark on the poll
alone left every new document unpaced (`::test_a_job_an_import_starts_itself_is_paced`).
`tests/test_background_settings.py::test_concurrent_unattended_callers_run_one_at_a_time_and_keep_the_pace`
(width 2) and `::test_a_new_books_first_chapters_rest_but_go_first` fail CI if this regresses.

**I-94. Background work nobody waits on is out of the runtime from the moment a question is asked until its answer ends.**
Holding back the next call is not enough: Ollama has no preemption, so an image read admitted 20
seconds before a question ran beside it and pushed the chat model out of memory. `run_admitted`
drops that call and makes it again afterwards, so it must be a whole call: a stream cannot be asked
again. The hold covers retrieval too, so a background-routed call the question itself makes runs
under `answering()`, or it waits for its own question. A question waits only for an image it asks
about (`runtime/question_figures.py`). `tests/test_questions_come_first.py` fails CI if this
regresses.

## Flashcards and practice

**I-34. A flashcard's excerpt is a span of the passage the card was written from, and every card records whether that was checked.**
A card is written from a passage or not at all. `grounding` has four states (`unchecked | verified |
unsupported | unverifiable`), because a boolean reads an uncheckable library as clean. The match
tolerates whitespace, elision, one trailing punctuation mark, and formatting a reader never sees
(markdown markup, PDF line-break hyphens); a lone `*` and an in-line hyphen are content.
`POST /flashcards/grounding/audit` recomputes without a model. `tests/test_flashcard_grounding.py` and `tests/test_flashcard_audit.py`
guard it.

**I-35. A card's passage is what was in its prompt, its section is where its quote is, and it is judged by neither the model that wrote it nor one that agrees with everything.**
`source_chunk_ids` records the chunks that reached the prompt (ids, `NULL` and `[]` are distinct).
`chunk_id` files the card under a section, so it is the chunk holding the quote (`home_chunk`),
never the call's first chunk: one call reads windows from across a book, and that put 26% of one
library's locatable cards in another chapter. `refile_cards` moves stored ones. Small judges said
yes to 53 of 59 cards, so `FLASHCARD_FACTUALITY_MODEL` has no default and an unnamed checker leaves
cards `unchecked`. Self-judging is refused against `effective_generation_model()`.
`scripts/smoke/S237.sh`, `tests/test_flashcard_factuality.py`, `tests/test_flashcard_passage.py`
and `tests/test_flashcard_section_filing.py` guard it.

**I-36. Generating more reads material the deck was not written from; a regeneration replaces exactly one source, and the deck stays until its replacement exists.**
`_passage_not_yet_used` takes the next unread run, sized like the replaced passage. Notes have no
unread material, so their replacements must differ by the note-scoped 0.85 cosine (rewordings
0.93-0.98, new cards 0.76-0.82). `POST /flashcards/regenerate` deletes nothing before new cards
exist and reports `requested` and `delivered`; `GET /flashcards/{id}/headroom` hides "add more" only
when nothing is left. `test_flashcard_regenerate_differs.py`, `test_material_headroom.py`,
`practiceDeck.test.ts` and `scripts/smoke/S243.sh` guard it.

**I-45. An evaluator is told the question, given only the passage the card came from, and never asked for a headline beside the breakdown it summarises.**
`run_containing` picks the contiguous run holding the card's verified quote (`source_chunk_ids` is per
call, not per card). A model-given headline contradicted its own dimensions in 24 of 90 verdicts, so
`_score_from_dimensions` computes it (`0.6*accuracy + 0.4*completeness`, `_DIMENSION_FLOOR`).
`test_teachback_passage_scope.py`, `test_teachback_grounding.py`, `test_teachback_rubric.py` and
`latestAttempts.test.ts` guard it.

**I-47. Cards and attempts are different counts, and a deleted card leaves both sides of "N of M reviewed".**
The header counts distinct cards, and planned means planned and still there:
`GET /sessions/{id}/remaining-cards` counts only ids that resolve. `verify-dock`'s
`checkProgressHeader` takes its cap from `GET /flashcards/{document_id}`, not the endpoint under
test. `studySessionService.test.ts` and `test_practice_run_tally.py` guard it.

**I-48. One generation call may not ask the same thing twice, judged on the answer too, and only within that call.**
`_repeats_this_call` refuses question cosine >= 0.78 and answer >= 0.75, bracketed by 0.8014/0.7614
(refused) and 0.7890/0.7410 (kept). Deck-wide, the same bars refuse a median 19.1% of a document's
cards; within a call, 3.8%. `test_flashcard_duplicate_rule.py` guards the bars and the scope.

**I-49. A pair of one entity is not a relationship, and co-occurrence weight grows fastest on what a document repeats most.**
`canonical_entities` has a row per mention, so a chunk naming someone twice paired them with
themselves (11.1% of edges). `add_co_occurrence` refuses self-pairs, reads exclude them and fold
directions, and `generate_from_graph` drops same-name pairs. Stored edges from older ingests remain
(#161). `test_entity_cooccurrence.py`, `test_graph.py` and `test_flashcard_from_graph.py` guard it.

**I-50. A question that points at its source cannot be answered away from it; key the gate on the referent, not a phrase list.**
The rule matches a source noun under a pointer (a demonstrative, a hand-over qualifier, an
attribution preposition, or the source as speaker). Bare "the document" and "in the context of" stay
allowed. It refuses 2.8% of cards, each read by hand. `test_flashcard_quality_gate.py` guards both
directions.

**I-52. Emptying a deck deletes the runs it emptied and none of their review events.**
`review_events` are the learner record. `purge_runs_without_live_cards` deletes a session only when
nothing it planned survives, inside the request that deletes the cards.
`test_regenerate_session_purge.py` and `test_card_delete_session_purge.py` guard it.

**I-83. A card is due only after its first review; an unseen card enters a session by the daily budget.**
Every generator writes `due_date=now`, so a due rule of `due_date <= now` counted 1,167 unseen cards
of the dev library's 1,258 "due" and turned a 91-review day into a pile. Every count and queue reads
`repos/card_due.py`: `review_due` (a scheduled state, date arrived) or `unseen` (`new`, date
arrived). The whole-library queue takes unseen cards up to `study_new_cards_per_day` less the cards
first reviewed since the user's midnight; a chosen scope takes its own. `held` and `archived` are
neither. `tests/test_due_count.py` fails if the due rule stops checking state.

**I-84. A quiz miss resets the card it tests; a right answer never moves a card's schedule.**
Picking the right option is recognition, which is easier than recall, so a right answer that
rated the card `good` would stretch its interval past what the learner can recall. An item is tied
to a card only when the card is filed in the item's passage and their quotes contain one another
(`quiz_builder._linked_card`). A miss or a partial answer on a tied item writes `again` through
`FSRSService.schedule` (I-82) with a `review_events` row in the quiz's session; a confident miss
also opens a misconception. A right answer writes nothing. `tests/test_quiz_api.py` fails CI if a
right answer moves the card or a miss does not reset it.

**I-85. A quiz's right answer is entailed by a sentence code chose; a wrong answer the material entails is dropped; the writer never judges.**
A model asked to pick what to test and to write wrong options alone chose licence pages and tables
of contents, and wrote "wrong" options the book states (DDIA recommends t-digest; the judge passed
it). Code picks the passage, refusing contents, licence, quotations and reference lists
(`quiz_material.unfit_reason`), and the key sentence or list items a question tests; the right
answer must be entailed by its key (`quiz_nli`, 0.8). A wrong answer is dropped when the passage
or one of the document's five nearest chunks entails it, so a true statement is never marked
wrong. A separate judge (`FLASHCARD_FACTUALITY_MODEL`, never the writer, I-35) must pick exactly
the right answers with the material. Without the entailment model no question is written. Each
refusal is counted as `quiz_reject_<kind>`, each dropped wrong answer as `quiz_drop_<kind>`.
`tests/test_quiz_parsers.py` fires every structural gate; `tests/test_quiz_api.py` the entailment
drop, the missing model, the judge and its self-judging refusal.

**I-91. A chapter pretest is never a review: it releases no held card, writes no review event and moves no schedule.**
A pretest asks a chapter's unpractised cards before the chapter is read, when a wrong answer is
expected and still helps. Rated as a review, those misses would reset cards the learner never
studied, and a released card would count as first seen at the pretest, so the retention
comparison (`services/retention.py`) would measure the pretest against itself. The pretest route
returns cards and stores only the chapter's arm; the reader sends no answer.
`tests/test_chapter_pretest.py` fails CI if a pretest changes a card's schedule, adds a review
event or a card state event.

**I-92. A recall answer earns credit only for the learner's own words: text the passage or the question supplied is cut before the grader reads it.**
The grader judges an answer against the passage, so the passage itself, pasted, is a perfect answer
to it: the product's own text would set the score.
`quiz_recall.credited` cuts every run of 15 or more words copied from the item's passage (a
definition recalled word for word runs to about a dozen) and of 5 or more from its question; an
answer with nothing left is refused without a call, and the grader reads only what is left. The
attempt keeps the whole answer, what was credited and how many words were cut.
`tests/test_quiz_recall.py` fails CI if a pasted passage is graded or reaches the grader.

**I-70. A section scope that names no section of the document is an error, never the whole document.**
Displays tidy headings (`_clean_title` drops a trailing colon) and two sections can share one, so
a lookup by heading misses or finds the wrong section; a miss that falls back to the book still
returns cards and looks like working generation. Scopes travel as `section_id`, and
`_fetch_section_chunks` raises `NotFound`. `tests/test_flashcard_section_filing.py` fails CI
otherwise; `scripts/smoke/S260.sh` checks the wire.

## Knowledge layer

**I-24. The graph import never clears a Kuzu lock or kills its holder.**
The kernel releases Kuzu's lock the instant the holder dies, so a stale lock cannot exist and
"clearing" one can only kill a live writer mid-write. A held lock is a real second process (an older
Luminary still running): the import records the domain `deferred` and retries next launch. This is a
POSIX statement; Windows locks are mandatory (roadmap, 0.13.x). `tests/test_graph_lock.py` guards it.

**I-63. Every graph row cascades from the row it describes.**
Kuzu had no foreign keys, so deleting a document left its entities and edges behind: 51% of
`CO_OCCURS` edges in a real library belonged to deleted documents and reached chat answers (#204,
#205), and deleted notes kept their nodes (#65). Each `graph_*` table references `documents`, `notes`,
`concepts` or `graph_entities` with `ON DELETE CASCADE`; a graph write for a row deleted mid-run fails
the foreign key and is dropped, never stored. Never add a graph table, or a column standing in for a
reference, without the cascade. `test_graph.py`, `test_note_graph.py` and `test_documents.py` guard it.
Flashcards follow the same rule: card generation outlives the request that started it, so
`flashcards.document_id` cascades from `documents` and a card for a deleted document is refused
(#242, `test_flashcard_document_key.py`). Tests whose subject is the card opt into stand-in
documents with the `card_documents` fixture.

## Ingestion

**I-38. A drawing primitive larger than its page is a container from a reflowed source, measured before clipping.**
`_MAX_PRIMITIVE_PAGE_SPAN` is 1.05, bracketed by real ink at up to 0.938x the page and containers
from 1.20x. Figures are separated from bordered prose by full-width-line share (`_MAX_PROSE_LINE_SHARE`
0.25, between 0.176 and 0.333), not text density. Extraction retires what it no longer produces only
on a complete pass. `tests/test_image_extractor.py` guards it.

**I-66. A transcript correction is a glossary term a model chose for a span code proposed, never text a model wrote.**
Terms come from the source's metadata and the learner's vocabulary; code proposes spans that read
like one (`MIN_SIMILARITY` 0.56, bracketed by "rack" -> "RAG" 0.571 and "Dara engineering is" ->
"DataEngBytes" 0.552) and are not ordinary words or a different number. Asked for a yes-list, the
local 4B model accepted 18 of 49 noise spans on a real talk ("find" -> "Flink"), so the model picks
between the two sentences, at temperature 0, on the local model, and a span is changed only when the
corrected sentence wins in both orders. On the same talk: none of the 49 accepted; 9 of 12 known
mishearings fixed in the unprimed transcript, all 5 left after priming in the primed one, and two runs
agreed. `tests/test_transcript_correction.py` guards both orders, the locality and the floor.

**I-68. A text source that is valid UTF-8 is decoded as UTF-8; the encoding is guessed only for bytes that are not.**
Statistical detectors call valid UTF-8 a Windows codepage when non-ASCII is sparse, and the result has
no replacement characters, so nothing downstream notices. chardet 6 misread 3 of 72 text sources in a
real library, storing "AbbÃ©" in the Federalist Papers; charset-normalizer misread 1 and reports a
BOM file as plain `utf_8`, which leaves U+FEFF in front of the text. `source_text.decode` tries strict
`utf-8-sig` first. `tests/test_source_text.py` guards it.

**I-74. An ingestion stage that runs twice on a document leaves what one run leaves.**
At startup, an ingestion the process lost resumes at the stage it had reached. The stored stage
shows which rows are complete, and the rows are the checkpoint, so the interrupted stage runs
again on top of its own partial output. A write that adds instead of replacing corrupts a
resumed document without failing: entity extraction without `replace` doubled every
entity's frequency. Embed upserts by chunk id, the keyword index and section summaries rewrite
their rows, and enrichment jobs are queued unless active. A run interrupted before entity
extraction finishes is cleared and ingested again from the file. One resume per run
(`MAX_INGEST_RESUMES`): a quit mid-ingest resumes, and a document that kills the process at
every launch fails at the next launch. `tests/test_ingestion_resume.py` fails CI if a stage
doubles its rows, or if a resume enters at the wrong stage or past the cap.

**I-75. A web article's image is located by a token set in the HTML, never by a URL read back
out of the markdown.**
Neither serialiser escapes anything: both write `![alt](src)` verbatim, so a `)` in the URL or a
`]` in the alt text ends the link early, and trafilatura keeps only a `src` ending in a raster
extension. InfoQ's CDN paths contain `filters:quality(85)`, which cut every diagram to one
broken URL while the report said complete. `_protect_images` swaps each `<img>` for a token, and
only tokens that survive extraction are downloaded. A file is kept only when its bytes are an
image, and `captured.images` counts stored copies, with every one that failed counted in
`dropped`. `TestImageMirroring` in `tests/test_article_extractor.py` fails CI if a URL shape
breaks the link on either serialiser, or if a failed image reads as captured.

**I-76. Whatever the article region drops that trafilatura would keep leaves the page before
either one reads it.**
Our region is trusted only while it holds 90% of trafilatura's words (`region_is_plausible`), so
removing content from one side alone reverts the import to the other. Dropped only from the region,
dev.to's comment thread (two thirds of the page) made the region read as a mis-pick, and the
fallback kept every comment and lost the heading text. `_prepare_html` calls
`drop_comment_threads` on the whole page. `TestCommentThreads` in `tests/test_article_extractor.py`
fails CI if a long thread survives or moves the import off the region.

**I-88. HTML emphasis becomes Markdown only as a delimiter run CommonMark can open and close.**
A marker that is not flanking stays literal text, and the browser that showed the page bold hid
it: `<b>a</b><b>b</b>` became `**a****b**`, `<b>a </b>b` became `**a **b`, and `<b>"a"</b>b` became
`**"a"**b`, each printed as asterisks in the reader. `flatten_emphasis` moves edge whitespace
outside the markers, joins adjacent runs, moves edge punctuation out where a word abuts it, and
drops the markers where no placement is valid. `TestEmphasisReachesTheReaderAsMarkup` in
`tests/test_article_extractor.py` renders every shape through CommonMark on both serialisers.

## Quality gates

**I-32. An eval metric that could not be computed is a failure, never a pass.**
Requested-but-uncomputed fails; not-requested is a skip (`_check(requested=)`). No `or 0.0`, no
`or 1.0`. Inputs too: a failed search raises and leaves every retrieval rate `None`.
`tests/test_eval_gate.py` and `tests/test_eval_search_failures.py` guard it. See the `eval-integrity`
skill.

**I-71. A dependency ships only under a licence `scripts/licence_policy.json` has decided.**
A licence is invisible in the code and in `uv add`, and the repository's `LICENSE` says nothing about
what an installer contains: AGPL-3.0 PyMuPDF and ebooklib shipped under an Apache-2.0 label (#378).
`scripts/check_licences.py`, in `make ci`, reads the licence of everything the installers install
(`uv export --group full`, non-dev `package-lock.json` entries, and the crates the desktop shell
links or builds with on each shipped target) and fails on a licence neither allowed nor excepted. An
SPDX expression passes only if every licence it names is allowed, so `MIT AND Custom` fails. An
exception holds only for the exact string it records, so a relicensing bump fails too.
`tests/test_check_licences.py` fails CI if a copyleft licence passes without one.

## Privacy & Local-First

**I-18. User content never reaches external telemetry, and every library's phone-home is switched off.**
Phoenix and Langfuse run locally. `import litellm` fetches a price list on every start unless
`LITELLM_LOCAL_MODEL_COST_MAP` is set; such switches are read at the library's own import, so they
are set in `app/__init__.py`. `tests/test_no_runtime_download.py` guards it.

**I-51. A macOS permission is enforced only in the signed bundle, and a missing usage string terminates rather than denies.**
`tauri dev` inherits the terminal's grant. The `.app` needs both the `Info.plist` usage string and the
entitlement, and an entitlements plist may carry no XML comment. `verify_signed.sh` checks both on
the built artefact. A feature reaching a camera, outside files or the network in a new way needs the
same pair.

**I-79. A route answers a paired device only if it declares a device scope; a new route is the app's alone.**
The middleware runs before routing and sees only a path, and the surface manifest lists whole
routers, so neither can say what a phone's token may do: before #532 it reached everything but
two routers, `PATCH /settings/llm` included, which sends every later question to the token
holder's key. `authorize_route` is an app-wide dependency that reads the matched route and
refuses a device unless the route declares a scope (`device_scope`) the token holds; the app's own
origin passes. A scope this build does not know grants nothing, and FastAPI's schema and docs
routes are re-registered as API routes so none escapes the check. Behind a same-host proxy
every request connects from 127.0.0.1: a forwarding header makes a request remote in every
configuration, and with a remote name set (`LUMINARY_ALLOWED_HOSTS`, or the phone's address in
Settings, read per request) so does a non-loopback address or `Host`.
A proxy that rewrites `Host` to loopback and forwards nothing (nginx's default `proxy_pass`)
cannot be told from this computer and is unsupported.
`tests/test_route_scopes.py` pins every route a device reaches and fails CI if one is added,
dropped, if a route skips the check, or if a local-only class answers a token;
`test_device_auth.py::test_a_request_through_a_proxy_here_needs_a_token` guards the proxy case.

**I-80. A file whose bytes a user or an imported source chose is served as an inert picture.**
The app's origin is the tokenless local principal (I-79), so an SVG opened there runs its script
with every right the app has. A note asset keeps only an image extension (an upload named
`.html` was stored and served back as one), and note, article, extracted and EPUB images go out
with `Content-Security-Policy: sandbox` and `nosniff` (`runtime/asset_response.py`). An `<img>`
ignores both, so nothing renders differently. `tests/test_images_api.py` fails CI if either goes.

**I-81. Every write to `notes` and `documents` reaches the change feed in its own transaction, through triggers that never use an OR conflict clause.**
Recording in the repos missed Core bulk statements and raw SQL, so triggers record each write
(`models.change_feed_triggers`, and a frozen copy in revision `ac7d219e984f`). SQLite applies the
outer statement's OR clause to a trigger's statements: under `INSERT OR IGNORE INTO notes`, a
trigger's `INSERT OR REPLACE` became `OR IGNORE` and a re-created note kept its tombstone. The
triggers delete the entity's row, then insert. `tests/test_change_feed.py` holds the bulk, raw and
re-created cases and that the models and the migration install the same triggers.

**I-82. Only the scheduler writes `last_review`; a change to a card's schedule that leaves it alone is logged by trigger.**
`FSRSService.schedule` logs each review in `card_state_events` with its rating. Every other
schedule change (creation, a bulk release of held cards, an archive) is logged by the triggers in
`models.card_state_triggers`, which fire only when `last_review` is unchanged, so a review is
never logged twice. A second writer of `last_review` would silence the trigger for its changes.
`tests/test_card_state_log.py` fires on a duplicate row and on a missing review row.

**I-87. A request from another machine is served only if it arrived over TLS, and only a relay on 127.0.0.1 may say so.**
A bearer token or pairing code sent over plain HTTP has crossed the network in clear before any
check runs, so `RequestAuthMiddleware` refuses a remote request (relayed, or from beyond loopback
with `LUMINARY_ALLOWED_HOSTS` set) whose scheme is not `https`/`wss`, with 403 and before it reads
either. TLS ends at `tailscale serve`, which relays from 127.0.0.1 with `X-Forwarded-Proto: https`;
uvicorn turns that into the scheme only for `FORWARDED_ALLOW_IPS`, 127.0.0.1 by default. Widening
it lets any admitted address claim HTTPS with a header. `tests/test_device_auth.py` fires on a
token and a pairing over plain HTTP, and on a forged header from another address through
uvicorn's own proxy-header middleware.

**I-89. A signed media link admits only a GET of the path it names, for its device, until it expires or the device is revoked.**
`<img>`, `<audio>` and pdf.js cannot send `Authorization`, so `POST /media-links` signs
(device, expiry, path) and the device sends `?sig=` instead of its token. The HMAC key lives
only in process memory and an expiry past ten minutes is refused, so a link outlives neither a
restart nor its window. `RequestAuthMiddleware` reads the device's row on every link, so a revoke
voids its links at once, and `authorize_route` admits a link only to a GET or HEAD on a route
declaring `media_link()`, never to a write or to more links. `tests/test_media_links.py` pins the
set of routes that take a link and fires on a wrong path, an expired, forged or revoked link,
a non-media route, and plain HTTP.

**I-93. A phone deletes its copy of the library only when the server says it was revoked.**
The server answered every bad token with one 401 and the phone deleted everything it had saved on
any 401, so another Luminary at the paired address (another library or checkout behind the same
ts.net name) wiped a still-paired phone. A cursor from another address also cleared the store,
so re-pairing the same library at a new port cost every saved document. `RequestAuthMiddleware`
now names each refusal in `code`: `device_revoked` for a row with `revoked_at`, `device_unknown`
otherwise. The phone clears only on `device_revoked`, or on a 401 with no code (a server from
before codes, so a revoked phone never keeps the library), and lists the library whole on an
address change, keeping every saved text the listing still names. A whole listing of another
library (another database reached at another address or under another space) holds the copies
it does not list, marked with their library's epoch, instead of deleting them; a restore, the
same space at the same address under a new epoch, still deletes what it left out. A revoke seals
the store before clearing it (`ReadingCache.seal`), so a save still running, the reader's or the
Keep on phone pass, cannot write text back after the delete. `tests/test_device_auth.py` fires on
the two codes; `frontend/src/mobile/sync.test.ts` on the codes, the codeless 401, a saved text
surviving a new address, held copies and their return, and a sealed store; `onRefusal` in
`usePhoneLibrary.test.ts` is the one place the phone decides to delete.

## Cross-platform

**I-54. `os.kill` is not a liveness probe on Windows: every signal but a console event terminates the target.**
Use `OpenProcess` plus `GetExitCodeProcess` to ask and `signal.raise_signal` to stop; branch, do not
port. `tests/test_parent_watch.py` pins both platforms.

**I-56. Reported RAM is installed RAM minus reservations on every OS but macOS, so every site that converts it to GB rounds up.**
A 16 GiB host reported 15GB and was refused. Every reader rounds up (`memory_profile.host_ram_gb`,
the install scripts, `get-luminary.*`, `supervisor.rs`); the reported figure never exceeds installed,
so this errs safely. `test_host_support.py` and
`test_installer_models.py::test_every_ram_reader_rounds_up` guard it.

**I-59. TLS is verified against the operating system's trust store, never a bundled CA list alone.**
Behind a TLS-inspecting proxy certifi's bundle rejected the company root. `app/__init__.py` calls
`truststore.inject_into_ssl()` before any client builds a context. A remaining failure is named by
`network_errors`: only a call to the local engine may blame it.
`tests/test_network_trust_and_optional_models.py` and `test_setup_and_paths.py` guard it.

**I-60. A graphics driver on disk is not a card the model server uses; the first load decides.**
`warmup._measure_offload` reads `/api/ps` after the first local answer and
`host_support.record_offload` keeps it; a model held wholly by the processor refuses with
`gpu_unused`. The measurement narrows the device verdict, never widens it, is retaken after an
upgrade or a CUDA runner change, and `LUMINARY_HOST_SUPPORTED` outranks it.
`tests/test_gpu_offload.py` guards it.

**I-61. The frontend's requests never wait on the machine's internet connection.**
TanStack Query's default `networkMode: "online"` pauses every request once the webview reports
`offline`, though the backend is on localhost. `createQueryClient` sets `networkMode: "always"`.
`frontend/src/lib/queryClient.test.ts` guards it.

**I-62. The AppImage never bundles a library that the host's graphics drivers link against.**
Mesa, EGL and Vulkan drivers come from the host but resolve against the bundle's libraries first, so
an old bundled libwayland killed the web process on current distributions; the build machine's own
Mesa cannot show it. `scripts/desktop/prune_appimage.sh` removes host-owned libraries;
`scripts/desktop/check_appimage_host_libs.sh` fails `desktop-installers.yml` when a current distro's
driver cannot resolve, and must fail against the unpruned image. `verify_installed.sh` requires the
shell's `page loaded` line.

**I-64. Every Ollama we start bounds llama-server's prompt cache; the desktop shell included.**
Unset, llama-server keeps up to 8192 MiB of host RAM in prompt-cache entries. qwen3.5 is hybrid, so
no entry is ever reused, and each one-shot background prompt adds about 210 MiB until the cap is
reached: the bundled 4B server held 13.4 GB beside a 5 GB vision server, and jetsam killed apps.
`supervisor.rs` clears the environment before spawning, so only `LLAMA_ARG_CACHE_RAM` set there
reaches it (512, as compose, both installers and `bootstrap.sh` set it, the last through launchd
and its own environment). `test_ollama_runtime_budget.py` (every launch path, every cap) and
`supervisor::tests::the_prompt_cache_is_bounded_whatever_env_says` guard it.
An Ollama we did not start is not bounded by any of that: `launchctl setenv` ends at reboot, and
Ollama.app then starts from the login items uncapped, which a source or dev run adopts. `/setup/
host-support` reads the server's cap on every fetch (a loaded runner's, else the environment it
hands the next one) and names how it was started, because each launch has its own fix: `launchctl
setenv` reaches Ollama.app and launchd jobs but never an `ollama serve` started from a terminal, and
a systemd server reads its unit. A verdict held from an earlier read once kept the banner up after
the fix. `background_call` unloads the model, with nothing in flight, once its runner holds 3 GB
more than `/api/ps` reports (capped peak 1.60 GB, uncapped passes 3 GB by call 13); that holds the
banner until that server restarts. `test_prompt_cache_guard.py` guards it.

**I-72. A staged tiktoken file is the exact bytes tiktoken pins, on every platform.**
A platform wheel can ship different data from the others: litellm 1.102.2's `win_amd64` wheel
carries its tiktoken files with CRLF line endings (cl100k_base 1,781,382 bytes, not 1,681,126).
tiktoken checks a cached file's sha256 at `import litellm`; on a mismatch it deletes the file,
downloads it from openaipublic.blob.core.windows.net and writes the install directory, and offline
the import fails. `repair_tiktoken_cache.py` converts a file only when the LF form matches a pinned
hash, and fails the stage otherwise. `test_repair_tiktoken_cache.py` guards it, and a file it
misses fails step 7 (8 on macOS) of `verify_stage.sh`, which watches every step that runs staged code.

**I-77. Anything the renderer draws without its markdown carries that markdown in `data-luminary-md`.**
A copy keeps only what is in the selected DOM, and Chrome drops KaTeX's `<annotation>` from it:
a formula, Mermaid diagram, Excalidraw figure, note-link chip or note image copied from a rendered
note otherwise pastes back as glyphs, or nothing. A paste restores only the shapes
`isCopySource` (`lib/copySource.ts`) accepts, so a web page cannot plant hidden text in a note.
`pasteMarkdown.test.ts` fails CI if a note with every format, rendered and stripped of annotations,
does not paste back as its source.

## Interface

**I-86. A UI colour, size, radius or shadow comes from the token layer.**
A raw palette class carries no dark-mode value unless its author added a `dark:` twin, and many
did not: the chat's quiz and gap cards drew light-only colours on the dark canvas.
A class with no mapping fails silently: `bg-destructive` generated no CSS, and a delete
confirmation's Confirm button rendered white on nothing. Roles are defined once per theme in
`index.css` and mapped in `tailwind.config.cjs` (`docs/design-system.md`). `check-design-tokens.mjs`
fails CI on styling outside the layer beyond `design-baseline.json`, which only shrinks;
`designTokens.test.ts` fails CI if a token pair loses contrast or right and wrong converge under
colour blindness.

## Retired numbers

Kept so existing references resolve.

| # | Now |
|---|---|
| I-1 | `patterns.md`: never share an `AsyncSession` across `asyncio.gather` tasks |
| I-3 | Retired with Kuzu (guard `get_next()` with `has_next()`); `graph_import_read.rows` still does |
| I-4 | `patterns.md`: FTS5 UNINDEXED columns are read through the content shadow table |
| I-5, I-6 | `patterns.md`: lazy imports for cycles; `get_settings` at module level |
| I-7 | `patterns.md`: persist before LLM calls in SSE generators, explicit rollback |
| I-8, I-10, I-11, I-12 | `patterns.md`, Frontend |
| I-13, I-14 | `CLAUDE.md`: `make ci` is the gate, `make smoke` the wire contract |
| I-15 | `CLAUDE.md` and a `.claude` hook: `uv` only |
| I-16 | `architecture.md`: the default path is local; cloud is opt-in |
| I-17 | merged into I-18 |
| I-19, I-20, I-21, I-22 | `concepts.md`: mastery is a stored scalar; the concept vector is derived; OKF is a projection; overrides survive re-parse |
| I-42 | `patterns.md`: a model's list field is flattened where it enters |
| I-44 | merged into I-36 |
| I-46 | merged into I-47 |
