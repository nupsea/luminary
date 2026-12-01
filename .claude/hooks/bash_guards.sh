#!/usr/bin/env bash
# PreToolUse(Bash) guards for this repo. Exit 2 blocks the call and shows stderr to Claude.
# Rules match a command where it runs, not anywhere in the text, so a commit message,
# echo or grep pattern that merely names a tool never trips them.
# Cases: backend/tests/test_claude_hooks.py.

command -v jq >/dev/null 2>&1 || exit 0
cmd=$(jq -r '.tool_input.command // ""')

block() {
    echo "BLOCK: $1" >&2
    exit 2
}

# One simple command per line, with env assignments and nice/time/env wrappers stripped.
# $1 = extra separator characters ("|" splits pipelines apart too).
segments() {
    # Redirections (2>&1, &>) are not command separators.
    printf '%s\n' "$cmd" | sed -E 's/[0-9]*>&[0-9-]*/>/g; s/&>/>/g' | tr ";&()$1" '\n\n\n\n\n' \
        | sed -E 's/^[[:space:]]+//; s/^((time|nice( +-n *-?[0-9]+)?|caffeinate( -[a-z]+)*|env|[A-Za-z_][A-Za-z0-9_]*=[^ ]*) +)*//'
}
runs() { segments '|' | grep -Eq "^($1)"; }

# I-15: uv only.
if runs '(uv +)?pip3? +install|([^ ]*/)?python[0-9.]* +-m +pip +install|poetry +(add|install|run)'; then
    block 'this repo is uv-only (I-15). Use: uv add <package>. Note uv pip install bypasses uv.lock and is also disallowed.'
fi

# Local model probes run under a memory ceiling (an unwrapped CoreML probe grew to ~50GB, 2026-09-16).
case "$cmd" in *capped_run.sh* | *MEM_CAP_GB*) capped=1 ;; *) capped=0 ;; esac
if [ "$capped" = 0 ]; then
    case "$cmd" in *CoreMLExecutionProvider*)
        block 'the CoreML execution provider recompiles the graph per input shape; on 2026-09-16 an unwrapped encoder probe grew to ~50GB and wedged the host. Use CPUExecutionProvider, or run it as: MEM_CAP_GB=12 scripts/capped_run.sh <command>.' ;;
    esac
    if segments '|' | grep -E '^(([^ ]*/)?python[0-9.]*( |$)|uv +run .*python)' | grep -Eq 'probe|scratchpad'; then
        block 'local probe scripts run under a memory ceiling. Re-run as: MEM_CAP_GB=12 scripts/capped_run.sh <command>.'
    fi
fi

# A bare `npx tsc` can resolve to an unrelated npm package that exits 0, and `-p .` on the
# solution-style tsconfig checks zero files: both report a clean type-check that never ran.
if runs 'npx +(-[^ ]+ +)*tsc( |$)'; then
    block 'do not type-check with npx tsc (it can resolve to an impostor package that exits 0). Use: frontend/node_modules/.bin/tsc -b frontend   (or make lint).'
fi

# Every worktree shares one stash list; a stash that saved nothing makes the next pop apply
# someone else's entry.
if runs 'git( +-C +[^ ]+)? +stash' && ! runs 'git( +-C +[^ ]+)? +stash +(list|show)'; then
    block 'git stash is shared by every worktree, and a no-op stash makes the next pop apply another entry. Commit to a scratch branch, or use a second worktree for an A/B.'
fi

# A pipe reports the last command's exit code, so `pytest | tail` reads green on failures.
case "$cmd" in *pipefail*) ;; *)
    if segments '' | grep -E '^(make +(ci|test|lint|smoke)|(uv +run +)?pytest|([^ ]*/)?python[0-9.]* +-m +pytest|uv +run .*pytest|([^ ]*/)?python[0-9.]* +[^ ]*quality_ratchet\.py|uv +run .*quality_ratchet\.py)' \
        | grep -Eq '(^|[^|])\|([^|]|$)'; then
        block 'piping a test or gate run replaces its exit code with the last command'"'"'s, so a failure reads as success. Drop the pipe, or redirect to a file (> run.log 2>&1) and Read it.'
    fi
    ;;
esac

exit 0
