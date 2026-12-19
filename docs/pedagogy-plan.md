---
description: Plan for 0.22.0, pedagogy measured - the learner's own delayed retention as the only evidence, then pretests, attempt-first Ask and free-recall quizzes judged by it. Deleted once it ships.
---

# Pedagogy measured

Luminary measures what a learner retained, per section, from their own reviews. Nothing it ships
is yet judged by that record: a feature is called good because its output passed a check, not
because the learner remembered more. This plan makes delayed, unassisted retrieval on the
learner's own material the evidence for every study feature, then adds the three features the
learning research supports most and the codebase already half-holds.

Status lives in `roadmap.md` (0.22.0). This file is the plan and is deleted when the work ships.

## The rule the design follows

**A study feature is evidenced only by delayed, unassisted retrieval on the learner's record:
the first review of the material at least a day later, with nothing on screen but the prompt.**
Not session scores, not a judge's rating of a tutor turn, not time spent. A judge score is a
metric Luminary supplies about its own output (`product-integrity.md`), and optimising a tutor
against one lowered blind expert ratings from 4.46 to 3.03 while the metric rose (Dominguez
Figaredo and Fernández De la Cruz, below).

## What the research changes

| Finding | Consequence here |
|---|---|
| AI raises task performance without raising learning; general-purpose chatbots did worst (Yan et al.; Stanford AI Hub for Education) | Ask, answering on demand, is the pattern the evidence warns about. Study contexts need an attempt before the answer (P3) |
| Tutors that withhold the answer or follow an instructor's design beat open chat on proctored, AI-free exams (19-university RCT, 0.26 SD class level; Nature 2025 physics RCT); a large course-integrated RCT found zero effect (EdWorkingPaper 26-1598) | Design, not access, decides the effect, and a null is common. Every feature here allows a no-go |
| Free recall is generative retrieval and builds stronger traces than recognition (Memdora; Pan and Sana) | Free recall over multiple choice (P4). It also routes around the quiz's measured wall: a tempting wrong option is close enough to be true about 3 times in 10 (`quiz.md`) |
| Pretesting before study improves later learning even when the pretest is answered wrongly, and holds with delayed feedback (Pan and Sana; Mera et al.) | A chapter pretest (P2). A wrong pretest answer is not a lapse |
| Micro-randomised trials evaluate a tutoring platform inside normal use (Medly GCSE trial) | One learner, many sections: the record supports within-learner comparisons with no cohort (P1) |

## Items, in order

Each item is one issue and one PR. P1 gates the rest: without it, P2 to P4 can only be
described, never claimed.

P1 to P4 are #627 to #630.

| | Item | Builds on | Done when |
|---|---|---|---|
| P1 | **Retention at delay, and a within-learner comparison.** A pure service reads the first review of each card at least 24 h after the card was introduced, per section. An arm is assigned per section at random when a feature applies, stored, and never reassigned. The report gives each arm's rate with its sample size and interval (`metrics.md`), and "not enough data" below a floor the bracketing cases set | `review_events` (#453), `repos/card_due.py`, `metrics.md` | Two checks fire on purpose: an A/A split of the maintainer's library reads no difference, and a planted difference in a fixture is detected. Neither saturates |
| P2 | **Chapter pretest.** Before a chapter is read, three to five of its grounded cards, answered by free recall, then shown with the passage. A pretest answer writes nothing to FSRS and opens no misconception | grounded chapter cards (I-34, I-35), `RecallRunner` | An invariant and its test: a pretest answer changes no card's schedule. P1 reports pretested against not-pretested chapters on the maintainer's library; a no-go is allowed |
| P3 | **Attempt first, in the reader's Ask.** A study toggle on the docked chat: a question about the open section first asks for the learner's own answer or offers a hint, then the passage, then Lumen's answer. The answer is always one tap away; nothing is withheld. Replaces the keyword-triggered Socratic intent (`chat_nodes/socratic.py`) rather than adding a second one | docked chat (`reader-panel.md`), teach-back grading | Citations and grounding identical with the toggle on and off over the Ask goldens; P1 reports retention on sections asked about with it on against off |
| P4 | **Quiz as free recall.** A short-answer item graded against its passage by the teach-back grader, available in every engine mode the grader runs in. Multiple choice stays Cloud-only and the distractor research stops until the off-repo label set can train a screen | `teachback_service.py`, `quiz_items` (`quiz.md`) | The grader credits only what the learner wrote, never the prompt or the passage text the item supplies (`product-integrity.md`), proven by a test that pastes the passage as the answer and is refused |

## Rules

- Every arm is the learner's own material. No benchmark corpus, no simulated learner, decides a
  pedagogy question.
- A feature that changes what the learner sees in an arm never changes what is claimed: citations
  and grounding checks are the same in both arms.
- The arm assignment and every result live under `library_root()` and travel with the snapshot.
  Nothing about a comparison leaves the machine in any engine mode.
- A pretest or a hint is never an FSRS rating. Only retrieval of a card the learner has studied is.
- No result is quoted from one library: the maintainer's library is a smoke test of the harness,
  and the report says so beside the number.

## Not in this plan

- Personalised answers from the learner record: `learner-model-plan.md`, stage 1, after P1.
- Inferred observations about the learner: never before 1.0 (`learner-model-plan.md`).
- A tutor that withholds the answer: autonomy over the learner's own material wins, and P3 keeps
  the answer one tap away.

## Open questions

- The 24 h floor for "delayed": FSRS's first interval for a new card is often under a day, so P1
  may read few qualifying reviews on a young library. Measure how many qualify on the maintainer's
  library before fixing the floor.
- Whether P1's arm unit is the section or the chapter: sections give more units, chapters give
  less contamination between arms.

## Sources

- Yan, Greiff, Lodge, Gašević, "Distinguishing performance gains from learning when using
  generative AI": https://arxiv.org/pdf/2605.13731
- Stanford, "What happens to learning when AI does the thinking for us?":
  https://news.stanford.edu/stories/2026/11/cognitive-offloading-thinking-ai
- "Instructor-designed AI improves learning in a randomized trial across 19 universities":
  https://arxiv.org/pdf/2611.19099
- "AI tutoring outperforms in-class active learning": https://www.nature.com/articles/s41598-025-97652-6
- "The Effects of Course-Integrated AI Tutoring on Student Performance and Engagement":
  https://edworkingpapers.com/sites/default/files/ai26-1598.pdf
- Dominguez Figaredo and Fernández De la Cruz, "The learner who does not learn":
  https://arxiv.org/pdf/2610.12125
- "Memdora: Designing Cognitively-Grounded Flashcard Interactions for AI-Powered Spaced
  Repetition": https://arxiv.org/pdf/2607.25096
- Pan and Sana, "Pretesting versus posttesting": https://pubmed.ncbi.nlm.nih.gov/33793291/
- "The Pretesting Effect: Exploring the Impact of Feedback and Final Test Timing":
  https://www.ncbi.nlm.nih.gov/pmc/articles/PMC12292081/
- "Practitioner-Led Micro-Randomised Trials of an AI Tutoring Platform in GCSE Science":
  https://arxiv.org/pdf/2609.14789
