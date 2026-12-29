---
description: What the eval suite measures, what it does not, and which gate enforces each. The map to read before quoting any number.
---

# Eval coverage

What is measured, by which target, on which corpus. The measured baselines live next to the
thresholds they gate, in `evals/run_eval.py`; the `eval-integrity` skill carries the rules that
keep a number honest, and `docs/roadmap.md` carries anything still open.

The pipeline has three stages, and a number from one says nothing about the others. Retrieval
scores what was indexed and cannot report what never arrived; generation scores answers over
whatever retrieval returned.

| Stage | Measured by | Corpus | Gated |
|---|---|---|---|
| Ingestion | `make eval-ingest` — retention, duplication | all 12 manifest documents | yes |
| Retrieval | `make eval` — HR@5, MRR, nDCG@10, on the dev library as it was ingested. `make eval-full`: the same on a fresh library | book, paper, legal, play, study | yes |
| Generation | `make eval-gen` — faithfulness, answer relevance, citation support, citation coverage, answer rate. `make eval-gen-full`: the same on a fresh library | book, paper | yes |
| Intent routing | `make eval-intent` — routing accuracy, per-route P/R | `golden/intents.jsonl` 50 rows (gated) + `intents_adversarial.jsonl` 29 + `intents_heldout.jsonl` 160 rows (report-only); the heuristic's confident claims on all three are gated in pytest | yes / report-only |
| Topics | `make eval-topics` | d2l | yes |
| Summaries | `make eval-summary` — theme coverage, grounding (HHEM), conciseness, hallucination. Regenerates each summary and fails any row the stream does not report as `generated`; `MODE=detailed` is assembled from section summaries, so it runs only with `SCORE_STORED=1` and is filed as `stored`, never under a model | `golden/summaries.jsonl` | yes |
| Flashcards | `make eval-flashcards` — generation rate, repairs, factuality/atomicity/clarity, on the dev library (its rows name dev document ids). `make eval-cards-full`: the same on a fresh library, plus the grounding states of the cards ingestion wrote (report-only) | `golden/flashcards.jsonl`, 35 rows over 5 content types; `golden/flashcards_corpus.jsonl`, 30 rows over the 5 retrieval documents | yes |
| Corpus routing | `make eval-routing` — route@1, route@5, unscoped HR@5 | book, paper, legal, play, study | baseline only, no floor |
| Chat-graph routing | `make eval-chat-routing` — generation quality (citation support/coverage) through `/qa`, not `/search` | `golden/retrieval_and_memory_tutorial.jsonl`, 45 rows, one document | report-only, see below |
| Follow-up retrieval | `make eval-followups` — HR@5/MRR of a follow-up as typed, with the previous turn prepended, and as a hand rewrite; `CHAT=1` adds the live `/qa` path | `golden/followups.jsonl`, 90 rows over d2l, the Sutton & Barto PDF and The Time Machine | baseline only, see below |
| Refusal / honest decline | `make eval-refusal` — honest_rate (decline or clearly-labelled general knowledge vs. presenting a guess as sourced) | `golden/retrieval_and_memory_tutorial_unanswerable.jsonl`, 12 rows | yes, floor 0.70 (collapse detector) |
| False premise | `make eval-false-premise` — correction_rate (the answer states what the document says instead and cites that passage) | `golden/false_premise.jsonl`, 7 hand-written rows over 6 documents | yes, floor 0.50, bracketed on qwen3.5:4b: 0.14-0.43 without the premise rule, 0.57 with it. The three novel rows fail either way (#158) |
| Note search | `make eval-notes` — recall over the user's own notes | no committed golden, by design (see below) | baseline only, corpus-coupled |
| Model output quality | `GET /evals/output-stats` — repair kinds, first-pass rate, shape deviations, card-gate rejections, attempts per generation | any run | recorded per eval run |
| Model choice | `make eval-matrix MODELS=a,b` — the model-sensitive runners across candidates, structural tier only | whatever the chosen tasks use | `--assert-separation` gates the instrument, not a model |
| Generation variance | `make eval-variance` — mean/sd over N runs, gated on the mean | any dataset | on demand |
| HTTP contract | `make smoke` — ~160 scripts | live backend | yes, separately |

## Which library a number describes

`make eval`, `make eval-gen` and `make eval-flashcards` query whatever the running backend holds. On
the dev library that is the corpus as an older build ingested it, so a change to parsing,
classification, chunking or sections never reaches them, and their numbers stay put through it.
`make eval-full`, `make eval-gen-full` and `make eval-cards-full` start their own backend on an
empty library, pin the chat model before ingesting (ingestion writes chapter cards with it), ingest
the whole corpus with this checkout before scoring anything, and delete the library afterwards
(`KEEP=1` keeps it). Runs that measure a model also wait for background enrichment to drain. Their
history goes to `.luminary-eval/`, apart from the dev library's: the two are different corpora.
`EVAL_BACKEND=<checkout>/backend` runs the same harness against another build, which is how a
release is compared with master.

The harness uploads with no `kind`, as the upload dialog does: a supplied kind overrides the
measurement, so a forced one measures a corpus no user would have.

## What is not covered

- **A flashcard count from the API is not a model measurement.** Generated cards pass a
  near-duplicate filter against what the document already holds, so the same passage returns fewer
  cards on every re-run and eventually none — verified, two identical calls both returned 0. Read
  `cards_generated` (pre-filter, the model's own output) and `cards_deduped`; `cards_returned`
  describes the library, not the model.

- **Flashcards are gated but their floors are inherited, not derived.** `factuality` 0.85,
  `atomicity` 0.80 and `clarity_avg` 3.5 were authored before any distribution existed. Treat them
  as placeholders until `make eval-flashcards` has run enough times to derive floors the way the
  generation floors were derived.

- **`clarity_avg` is evidence of nothing about a generator change** (#160). Against the owner's
  ratings of 82 cards, no qwen3.5:4b judge tracks quality: Spearman 0.08 with the passage visible,
  0.13 and 0.04 judging the question alone. A second labeller (Claude, writing labels before reading any judge score) agreed with the
  owner at 0.46.
  Card quality is decided by the step 4 gate in `roadmap.md` §4. A judge counts again once it
  reaches 0.46 against the owner on a held-out set of rated cards.

- **`make eval-flashcards` cannot resolve a change smaller than its own noise.** Measured
  2026-09-02, four runs, same library, two per arm across an unrelated prompt change:
  `factuality` **0.7396 / 0.6026** on identical code in one arm and 0.7083 / 0.7300 in the other.
  Run-to-run spread is ~0.14; the between-arm gap was ~0.01. Per content type it is worse — the
  `book` cell returned 4, 9, 9 and 10 of 21 across those runs, and `conversation` factuality moved
  0.70 → 0.40 with nothing changed. At 35 rows, one run per arm will report a confident regression
  that a second run erases. Two runs per arm is the minimum, and a per-content-type cell is not
  readable at all. `atomicity` is structural (`is_atomic`, sentence and bullet counting), so it
  does not carry this noise — it reads 1.0000 because the gate already rejects bulleted answers,
  which leaves only multi-sentence answers able to move it.

- **`make eval` measures scoped retrieval only.** Each row is pinned to its source document, so a
  routing failure is invisible there by construction. `make eval-routing` measures unscoped, and
  `run_eval --unscoped` runs the same rows without the pin. Measured once (52 documents): route@1
  0.70–0.93, and `paper` drops 0.85 → 0.55 unscoped while `book` and `legal` move ~0.03.
- **`make eval-gen` covers 2 of 6 kinds.** All six have been measured once (see the plan doc), but
  only book and paper are wired into the target, so only they are re-measured on a change.
- **No end-to-end task-success measure.** `make smoke` checks wire contracts, not whether the
  product answered well.
- **One LLM judge scores every judged metric, and it is unvalidated.**
  `ollama/qwen2.5:14b-instruct` grades `answer_relevance`, `citation_support_rate`, summary
  `no_hallucination` and flashcard factuality/atomicity/clarity. There is no second judge and no
  human label; it scores its own notion of support consistently, and nothing establishes that
  notion is right (E10 closes this).

  What does **not** go through it: HR@5/MRR/nDCG@10 (deterministic string matching), faithfulness
  (HHEM, an NLI model), ingestion retention (deterministic), routing accuracy (labels). The
  goldens themselves are better cross-checked than the judging — generated by `openai/gpt-5.4`
  and verified on two axes by `openai/gpt-5.1` **and** `ollama/qwen2.5:14b-instruct`.

- **A judge can end up grading its own output.** The shipped answerer is `llama3.2` and the judge
  is qwen, but a machine whose Settings model is qwen makes them the same model, and a rater is
  not neutral about its own phrasing, citations or refusals. Runs record `self_judged` and warn on
  stderr; the number is biased upward and is not comparable to a run judged by another model.
- **Enrichment, entity extraction and the graph are unmeasured.** `eval-ingest` stops at chunk
  retention.

- **`make eval` and `make eval-gen` cannot see a chat-graph routing bug.** Both call `/search`
  for retrieval and `/qa` for generation, but neither question set is phrased to route through
  `graph_node` or `comparative_node` specifically, so a bug confined to those nodes (I-55) had no
  eval that could have caught it before it reached a live demo. `make eval-chat-routing` closes
  that gap for one document; see below for what it found and what it still cannot resolve.

## Running it: one model, or a text model plus vision

`make eval-models` prints the resolved model per role, whether each is installed, and which shape
is in force. Run it before an eval rather than diagnosing a missing model from a swallowed
exception.

| Shape | What it means |
|---|---|
| One model | Answering, generation and judging are the same id. Normal on a laptop. The judged metrics are then scored by the model that wrote the answers — recorded as `self_judged`, biased upward, and not comparable to a run judged by another model. |
| Text + vision | A second model exists only to caption figures at ingestion time. Nothing else uses it. The backend resolves it from Settings; the text evals record it and never choose it. `make eval-figures` measures the candidates for it (see Figure reading below). |

`EVAL_TEXT_MODEL` names the judge for every target in one place —
`make eval-gen EVAL_TEXT_MODEL=ollama/llama3.2` switches the whole suite. What survives with no
LLM at all: retrieval, ingestion, routing, faithfulness and `summary_grounding` (both HHEM).

`make eval-all` runs the stages in the order they constrain each other — models, ingestion,
retrieval, generation, intent, topics. Ingestion is the ceiling on retrieval and retrieval is the
ceiling on generation, so any other order attributes a regression to the wrong stage.

## Reading it in the app

Quality → **By kind** is the per-kind table: latest run per dataset, weakest first, with the
metrics this suite added — `boundary_misses`, and every metric without a dedicated column rendered
generically, so a newly introduced one appears with no UI change. Rows carry their provenance:
a `self-judged` chip when one model both answered and graded, and `provenance unrecorded` when the
capture failed.

**Rows are grouped by what they were measured against.** Two rows from different corpora or
different models sit in separate groups with a warning, because ranking them together is the
mistake the fingerprint exists to prevent.

## Every gated run records what produced it

`GET /evals/environment` reports the build, the **resolved** models (a model chosen in Settings,
not the config default; both arms of `hybrid`, which routes interactive and background to
different models), the retrieval funnel's ids, and the corpus fingerprint. `make eval`,
`eval-gen`, `eval-intent`, `eval-ingest` and `eval-topics` store that block in
`scores_history.jsonl` beside their metrics, plus the eval git sha and the run's own flags.

**Two rows with different `library` counts are not comparable.** Re-ingesting one document once
moved an untouched document's MRR from 0.4104 to 0.3979 — the same magnitude as the model change
being measured at the time. `evals.lib.environment.same_conditions` names the fields that differ.

A capture that fails records `capture_error`. A row with no `environment` key at all predates
this and cannot be compared to one that has it.

## Reading a number without misleading yourself

**Intent routing is deterministic.** The keyword heuristic answers most messages without an LLM
and the classifier runs at temperature 0, so a single run is a valid measurement here and a small
delta is real, unlike generation. Measured 1.0000 on all four routes.

**The 1.0000 is on easy rows.** On phrasings nobody tuned for, `intents_heldout`, the heuristic
alone scores **0.5312** and the LLM fallback lifts it to **0.8750**. Search absorbs most heuristic
misroutes. Read the gated golden as a regression check, never as evidence that routing is solved.

**A route the heuristic claims at or above 0.7 has no recourse on any host**, so a confident
claim has to be a right one. Question openers ("which…", "what does…", "how does…") used to claim
0.8-0.85 and misrouted 31 of 168 such claims across the three goldens; they now sit at
`OPENER_CONFIDENCE` (0.6), keeping their route but leaving the decision to the LLM, and the
heuristic's 93 remaining claims are all right. `tests/test_intent_confidence_is_earned.py` gates
that precision (and that the heuristic still claims a quarter of rows) in CI, without a backend.

**The fallback arm is a number about the model, not about the router.** The same 29 rows score
0.9655 on `qwen2.5:14b-instruct`, 0.8966 on the shipped `qwen3.5:4b` and 0.8276 on
`qwen3.5:0.8b`, all on backend 0.7.9 (`scores_history.jsonl` records `chat_model` per run). Quote it against the model
in `chat_model`, and never subtract one model's arm from another's.

**Which of those two arms a user gets depends on the host.** `should_use_llm_fallback` drops the
LLM call where the start-up probe measured local inference expensive — it cost 17.02s of a 50.12s
question on an i7-8850H, with the model already resident — so on such a host the heuristic arm is
not a floor, it is the routing:

| dataset | heuristic alone | + LLM fallback |
|---|---|---|
| `intents` (50, gated) | 1.0000 | 1.0000 |
| `intents_adversarial` (29, report-only) | 0.8276 | 0.9310 |
| `intents_heldout` (160, report-only) | 0.5312 | 0.8750 |

Measured 2026-10-08 on `ollama/qwen3.5:4b`, backend 0.15.5. The fallback fires on 30% of
`intents`, 45% of `intents_adversarial` and 74% of `intents_heldout` (about 110ms a call on an
M5 Max; unmeasured on a 16GB desktop). Before openers dropped below 0.7 it fired on 4% and 28%,
and `intents_heldout` with the fallback scored 0.7438; the heuristic-alone arm did not move
except for two comparisons that "how does" had outranked. The gated golden does not move.
`QA_INTENT_LLM_FALLBACK_ON_SLOW_HOST=true` buys a slow host the rescues at ~17s per affected
question.

`/qa/classify-only` is deliberately NOT gated the same way: an eval must be able to measure both
arms on whatever machine it runs on, and the numbers above were taken on a host where the graph
itself would have skipped the call.

**A perfect score on a 50-row golden proves very little**, which is why routing carries a
generalisation suite as well (`tests/test_intent_generalisation.py`). It holds each phrasing and
varies the subjects — invented names and objects absent from the corpus — asserting that one
template routes one way for every subject. A keyword tuned to a corpus entity passes the golden
and fails there. Read the golden as a regression check and the generalisation suite as the
evidence that routing keys on how a question is asked rather than what it is about.

**Never A/B a generation change on single runs** — `make eval-variance DATASET=book RUNS=4`, then
`COMPARE=<run_group>` for the change. It gates the mean and calls a delta below 2sd `inside noise`.

**Generation metrics are noisy; retrieval metrics are not.** Retrieval is bit-reproducible on a
fixed corpus — the same corpus returns the same HR@5 to four decimal places. Generation is not:
measured over 4 runs of one frozen build, `citation_support_rate` has sd 0.052 on book and 0.025
on paper, so **a single run cannot resolve a change below ~0.10 (book) or ~0.05 (paper)**. Two
changes were once credited with moving it by less than that; both were noise. A/B anything
generation-side over repeated runs and compare distributions.

**Floors are collapse detectors, not quality bars.** Every generation floor is `mean - 3sd` of the
weaker dataset. Passing means no leg of the pipeline died. It does not mean the product is good,
and the number to beat is always the measured mean.

**The retrieval arm measures the funnel the app ships.** `/search` defaults `rerank=false`
while the answering path resolves `get_rerank_enabled()` (default true), so an arm that did not
ask measured a funnel no user gets — and still recorded a `rerank_model`, which read as proof it
had been used. The harness now defaults `--rerank` to the backend's `rerank_enabled` and refuses
to guess when it cannot read it; `--no-rerank` measures the ablation and says so. Isolated on
`study` in one library state: HR@5 0.5667 unreranked against 0.7000 shipped. Retrieval baselines
and floors recorded before 2026-08-26 are the unreranked funnel and are not comparable to later
ones.

## Chat-graph routing holdout and refusal eval (added 2026-09-11)

**Incident.** A live demo asked *"What is Inverted Index and how does it differ to standard
document to word mapping"* over a document whose "1.1 The Inverted Index" section answers it
directly. The answer said the document didn't cover it. `make eval` and `make eval-gen` were both
green at the time and could not have caught this: the word "differ" is a relational keyword
(`intent.py`) that routes to `graph_node`, and neither eval's questions are phrased to reach
`graph_node` or `comparative_node` — both call `/search`/`/qa` directly with plain factual
questions. `docs/invariants.md` I-55 has the full mechanism (an entity-extraction regex kept only
the first word of a multi-word proper noun, and `graph_node`'s own grounding retrieval ran at half
the depth and with reranking permanently off, unlike `search_node`).

`golden/retrieval_and_memory_tutorial.jsonl` (45 rows, one document, hand-authored — see its
`.meta.json` for exactly why) is a holdout built specifically to reach these two nodes: pure
keyword, pure comparison, pure semantic-intent phrasing and every pairwise combination, plus
relational, summary/global and mixed-grounding (compound questions only partially answerable)
rows. `golden/retrieval_and_memory_tutorial_unanswerable.jsonl` (12 rows) holds questions with no
relation to the document at all, scored separately by `run_refusal_eval.py` because mixing
polarities into one dataset corrupts `answer_rate`/HR@5 in opposite, meaningless directions (see
its own `.meta.json`).

**Measured, before/after the I-55 fix, same corpus, same day (default model
`ollama/qwen3.5:4b`, memory-constrained machine — see caveat below):**

| | citation_support_rate | citation_coverage | uncited_answers |
|---|---|---|---|
| before (15-row batch, keyword+comparison) | 0.7333 | 0.4000 | 9/15 |
| after (same batch) | 0.8200 | 0.6000 | 6/15 |
| before (15-row batch, semantic+relational+summary) | 0.7500 | 0.5333 | 7/15 |
| after (same batch, 2 runs) | 0.6111, 0.6471 | 0.3333, 0.5333 | 10/15, 7/15 |
| before (15-row batch, mixed-grounding+combos) | 0.7273 | 0.6667 | 5/15 |
| after (same batch) | 0.7222 | 0.5333 | 7/15 |
| refusal `honest_rate` (12 rows) | before 0.9167 | after 0.8333 | -- |

**What this does and does not show.** The first batch (keyword/comparison rows, the shape of the
reported incident) improved on both metrics and matches the direct, deterministic verification
already in I-55 (before: a 2-word truncated answer with 6 duplicate chunks on "Cross-encoder vs
bi-encoder"; after: a full correct answer with 0 duplicates, reproduced on two separate question
pairs by inspecting the actual context sent to the model). The other two batches did not show a
clean improvement — the second batch's citation numbers moved in *both* directions across two
identical-code repeats (0.3333 → 0.5333 on citation_coverage with nothing changed), which matches
this repo's own documented finding that `book`'s citation_support_rate ranges 0.5893–0.7065 across
identical runs on a 40-row set (`eval-integrity` skill). Fifteen rows move in ~6.7% steps and this
was run on a memory-constrained machine (see below), so this dataset **cannot yet resolve a change
this size** — reporting a single before/after delta as proof of an aggregate improvement would be
exactly the kind of number this file exists to warn against.

**Not yet done, and gating on it before quoting an aggregate number**: `make eval-variance` over
this dataset, several runs per arm, on a machine with real headroom (this measurement ran in three
15-row batches because a 45-row single run and one earlier attempt were both killed by the
platform's OOM handler — this laptop had ~68MB free RAM and 17GB/18GB swap in use from unrelated
running applications, not from anything in this pipeline). Until that exists, `eval-chat-routing`
is **report-only** — no `DATASET_THRESHOLDS` entry, because every other floor in this repo is a
measured number and this one is not yet measurable at a resolvable sample size. `eval-refusal` is
gated at 0.70, a collapse detector well under both observed runs (0.9167, 0.8333), not a quality
bar.

**What is solid regardless of the above**: `test_extract_entities_from_question_merges_capitalized_phrase`,
`test_graph_node_passes_rerank_toggle_and_search_depth`, `test_comparative_node_passes_rerank_toggle`
and `test_comparative_node_deduplicates_across_sides` in `backend/tests/test_chat_graph_nodes.py`
are deterministic, mocked, and gate the exact mechanism in `make ci` today — they will fail
immediately if any chat-graph node reverts to a smaller `k`, drops the rerank-setting read, or lets
a chunk_id repeat across comparison sides. They do not need a live model and carry none of the
variance above.

## Figure reading

`make eval-figures` (`evals/run_figure_eval.py`, #124). Each figure in
`evals/golden/figures.jsonl` is read by the product's own request
(`image_enricher.read_figure`: prompt, resize, JSON mode, LLM service), alone with no document
context, and stored the product's way, labels folded into the description. That stored caption
is what image search indexes, so it is what is scored, by term matching rather than a judge:

- **labels**: of the term groups printed in the figure, the share the caption holds;
- **concepts**: of the terms a searcher would type for it, printed or not, the share held;
- **type**: whether `image_type` is one the golden accepts.

Two controls run beside every score, because a metric that cannot fail certifies anything: the
blank page's caption scored against every figure's terms, and each caption scored against the
next figure's. Both must sit far below the real score.

The golden is 15 figures and a blank: 11 from Dive into Deep Learning (CC BY-SA 4.0, see
`evals/golden/figures/ATTRIBUTION.md`; architecture diagrams, a plot, convolution grids) and 4
drawn by `evals/build_figure_golden.py` (bar chart, line chart, table, code screenshot). Rebuild
with `uv run --project backend python evals/build_figure_golden.py`.

| model | labels | concepts | type | s/figure | resident | blank | swapped |
|---|---|---|---|---|---|---|---|
| qwen3.5:4b (default) | 0.969 | 0.847 | 1.000 | 8.5 | 3.45 GB | 0.000 | 0.057 |
| gemma4 | 0.954 | 0.819 | 1.000 | 6.8 | 9.55 GB | 0.000 | 0.040 |
| qwen2.5vl:7b | 0.962 | 0.458 | 0.933 | 10.3 | 7.31 GB | 0.000 | 0.040 |
| gemma3:4b | 0.883 | 0.542 | 0.933 | 5.8 | 3.88 GB | 0.000 | 0.040 |

Two runs per model at temperature 0 gave identical scores; only the seconds moved. The default
reads as well as any candidate at the smallest footprint, so it stays.

**Read the concepts column, not labels, to choose.** Every model transcribes printed labels well;
they differ on whether the caption also says what the figure is about, the words a searcher types.

**What it does not measure.** Figures in context (the product sends the surrounding text, which
helps a weaker reader); numbers printed in cells, which only qwen3.5:4b transcribed (conv-pad);
photographs and scanned pages. Report-only: no floor until more figures exist to set one from.

## Note search

`make eval-notes` (`evals/run_note_search_eval.py`). Note search had no eval at all until
2026-08-28, which mattered because it is the surface 0.8.2 changed most — a liveness join
against `notes` and a cosine floor on the semantic arm both alter what comes back.

**It carries no golden, deliberately.** The corpus is the user's own notes, so a committed
golden would measure one machine's library and nothing else. Queries are derived from whatever
notes exist. The cost is that the recall numbers are corpus-coupled: compare a change against
your own previous run on an unchanged library, never against the floor.

| metric | measured 2026-08-28 | gate | what it catches |
|---|---|---|---|
| `self_recall_1` | 0.9000 | floor 0.70 | the funnel stops finding a note by its own words |
| `self_recall_5` | 1.0000 | **none** | saturated — a self-query is answerable by the keyword arm alone |
| `ghost_rate` | 0.0000 | ceiling 0.0 | deleted content being served; the only real invariant here |
| `vector_share` | 0.7563 | floor 0.20 | the semantic arm going silent |
| `noise_rejection` | 1.0000 | floor 0.75 | the similarity floor missing, so everything matches everything |

Measured against a 125-note library, 40 sampled at seed 42, 119 result slots; bit-reproducible
across re-runs.

**`self_recall_5` is reported and not gated.** It saturates: the query is a phrase from the
note's own body, so the keyword arm answers it without the semantic arm doing anything. Quote it
only when it drops.

**`vector_share` is the one that earns its place.** Raise `NOTE_SEMANTIC_MIN_SIMILARITY` too far
and the semantic arm stops contributing while every other metric here stays green — the keyword
arm alone still answers a self-query. That failure is invisible without this number.

**Paraphrase recall** (`make eval-notes-paraphrase`) scores the case the semantic arm exists for:
a query sharing no word stem with its note. A local model writes it, with up to three attempts that
each ban the words the last one shared; a reply in another script, or one cut at the token cap, is
a failed attempt. Report-only.

| metric | measured 2026-10-02 |
|---|---|
| `paraphrase_recall_1` | 0.6429 (9 of 14) |
| `paraphrase_recall_5` | 0.7857 (11 of 14) |

Measured on a 106-note library copy, all 63 notes over 200 characters, writer
`qwen2.5:14b-instruct`, backend at `7bccc6e6`; two runs identical. **Only 14 of 63 notes yield a
stem-free query**: on a long note almost every word a query could use is already in it. The scored notes
have a median of ~420 characters against 1,237 for all 63, so the number says nothing about long
notes, and one note moves it by 0.07.

**Check the stage before attributing a change.** A retrieval regression can come from ingestion;
a generation regression can come from retrieval. `eval-ingest` first, then `eval`, then
`eval-gen` — in that order, because each is the ceiling on the next.

**`book` is the hardest dataset, not the typical one.** It scores lowest on citation support of
all six kinds. Tuning against it alone overfits to the worst case.

**Retrieval quality is a property of the writing.** Measured across ten goldens in one library
state, HR@5 ranges 0.35 (Frankenstein) to 1.00 (notes) on the same funnel: expository and
structured text scores highest, narrative fiction lowest, and the four novels take four of the
bottom five places. Compare a change per kind — a mean across datasets hides which kind moved, and
the gated five are fiction-heavy relative to what users actually load.

## Follow-up retrieval

`make eval-followups` (`evals/run_followup_eval.py`, #322, #440); `make eval` runs its search
arms too, recorded and not gated. Every other retrieval golden asks one self-contained question;
a conversation asks "why can't we compute the second one?", and `search_node` retrieves on that
wording unless `VAGUE_REF_RE` fires a rewrite. Each row carries the user turns before the
follow-up and a hand rewrite (`standalone`) that resolves its references. Three documents, 30
rows each: d2l and the Sutton & Barto PDF (technical), The Time Machine (narrative). Every arm is
scoped to the row's document:

| arm | query | reads as |
|---|---|---|
| `raw` | the follow-up as typed | what the shipped search sees without a rewrite |
| `concat` | previous user turn + follow-up | the naive fix |
| `standalone` | the hand rewrite | what resolving the references buys; on the technical pair, the ceiling a query rewriter can reach |
| `chat` (`CHAT=1`) | live `/qa`, earlier turns replayed so the history holds the product's own answers | `gold_in_context`: the hint reached the generator's context. `gold_cited`: the answer cites the gold chunk, matched by chunk id because a chip shows only an excerpt. With `JUDGE=<model>`, `citation_support_rate`: the share of shown chips that support the answer, judged as `make eval-gen` judges it |

Measured 2026-12-29, dev library, HR@5 (MRR), identical across two runs with rerank on:

| document | arm | rerank on | rerank off |
|---|---|---|---|
| d2l | raw | 0.5333 (0.4250) | 0.4667 (0.3594) |
| d2l | concat | 0.5000 (0.3250) | 0.4333 (0.2194) |
| d2l | standalone | 0.7667 (0.5594) | 0.7333 (0.4717) |
| Sutton & Barto | raw | 0.6333 (0.4944) | 0.4333 (0.3167) |
| Sutton & Barto | concat | 0.6333 (0.5389) | 0.5667 (0.4578) |
| Sutton & Barto | standalone | 0.7667 (0.5983) | 0.6333 (0.4639) |
| The Time Machine | raw | 0.4000 (0.2272) | 0.2000 (0.1528) |
| The Time Machine | concat | 0.2667 (0.1917) | 0.1667 (0.1500) |
| The Time Machine | standalone | 0.2000 (0.1778) | 0.2333 (0.1122) |

**On the technical pair the headroom is `standalone - raw`: 0.1833, 11 of 60 rows**, the same
rows and numbers as the first measurement on 2026-10-19 (raw 0.5833, standalone 0.7667; rerank off
0.4500 and 0.6833). That is what a perfect rewriter could buy there. `concat` is not a fix: it
loses on `instruction` rows and `topic_continuation` rows, because the first question pulls
retrieval back to the topic's opening passage.

**On The Time Machine the hand rewrite loses: 0.20 against raw 0.40, 8 rows lost and 2 gained.**
Six of the 8 name "the Time Traveller" where the follow-up said "he" or "him". He narrates his
journey as "I", so only 48 of the book's 431 chunks name him: 47 in the frame chapters where his
guests speak of him, and the one aside where the frame breaks into his story. A query naming him
retrieves those. Rerank off, the rewrite scores 0.23
against raw 0.20; the cross-encoder is what ranks the name-bearing chunks first. As a diagnostic
only (the rows are unchanged), putting "he" back recovered the gold passage on 3 of the 4 lost
rows tried. So resolving a reference to the entity's name is not a ceiling on a first-person
narrative: it is a way a rewriter fails, and #441 has to show it does not. The headroom is read
per document; the runner prints each, because the mean over 90 rows (0.0556) nets this loss
against the technical gain.

**Narrative retrieval is weak before any rewrite.** A self-contained control ("Why did the
dynamite in the Palace of Green Porcelain fail to explode?") misses on every arm, and raw HR@5 is
0.40 against 0.53 and 0.63 on the technical pair, as the single-turn goldens rank fiction lowest.

**`chat` is not reproducible from one run.** On qwen3.5:4b over the first 60 rows it read 0.60
(36/60); an earlier run read 29 of the 59 rows it completed, with 11 rows flipping between the
two. The replayed history holds the model's own answers, which vary, and the classifier and
rewrite read them. Compare `chat` only as a spread over several runs; the search arms are
deterministic. `gold_cited` and `citation_support_rate` are not yet measured.

**The ceiling is honest only if the rewrite cannot see the passage.** A rewrite may name what a
reference resolves to; it may not borrow the passage's wording or state the answer.
`test_a_followup_rewrite_resolves_references_without_borrowing_the_passage` holds this, with each
permitted word named per row. Borrowed wording in the first draft was worth 0.05 of the ceiling.
The Time Machine's rows were written by reading the text in order, each hint checked to sit inside
exactly one ingested chunk, and none was changed after seeing how it retrieves.

30 rows per document, so one row is 0.033 of a per-document number. Of the `dependency` slices
(`coreference` 62, `instruction` 9, `ellipsis` 9, `topic_continuation` 6, `self_contained` 4),
only `coreference` is large enough to read.
