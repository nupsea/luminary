# Quiz quality harness: Mac Studio handoff

Scripts, results and review verdicts for the quiz work on PR #572 (`feature/quiz-engine`). This
branch is an orphan: it shares no history with Luminary and is never merged.

The archive `lm-quiz-handoff-2026-11-28.tar.gz` (copied from the laptop) holds what a public repo
cannot: the test library and the files that quote the books. Add the worktrees before unpacking it:

```sh
cd ~/DEV/LM/learning-mate        # clone github.com/nupsea/luminary first if absent
git fetch origin feature/quiz-engine chore/quiz-mac-studio-handoff
git worktree add ../lm-quiz-engine feature/quiz-engine
git worktree add ../lm-quiz-verify-scripts chore/quiz-mac-studio-handoff
tar -xzf ../lm-quiz-handoff-2026-11-28.tar.gz -C ~/DEV/LM
```

Then [`HANDOFF-mac-studio.md`](HANDOFF-mac-studio.md), from step 3.
