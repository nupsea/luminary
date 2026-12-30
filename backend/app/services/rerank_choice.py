"""Which cross-encoder reranks: the fast default or the accurate opt-in (#446).

On the 0.24.0 screens the accurate model put the answering passage in the top
five more often on every eval book (HR@5 +5 to +22.5 points) and took ten times
as long per search, about four seconds against 0.4 on an M-series CPU. That is a
trade a learner makes, so it is a choice and never the default.

Two questions are kept apart. `chosen()` is what the learner asked for.
`active_spec()` is what reranks *now*: the chosen model once its weights are on
disk, else the standard one. Loading an uncached model would download it, and
that must not happen on the search path (I-57).
"""

from pathlib import Path
from typing import Literal

from app.services import model_prefetch

RerankChoice = Literal["standard", "accurate"]

STANDARD: RerankChoice = "standard"
ACCURATE: RerankChoice = "accurate"

# The prefetch key each choice downloads into.
_SPEC_KEY: dict[RerankChoice, str] = {STANDARD: "reranker", ACCURATE: "reranker_accurate"}

TRADE_OFFS: dict[RerankChoice, str] = {
    STANDARD: "Fast: a fraction of a second per search.",
    ACCURATE: "Puts the passage that answers your question first more often. Each search "
    "takes several seconds longer, and it needs about 2 GB more memory.",
}

# The raw logit at which a passage reads as relevant (I-73). Each model has its own
# scale, so each has its own threshold, read off the 0.24.0 eval books:
# - standard: 0. "5-string vs 6-string bass guitar?" library-wide scored -0.41 and
#   must read low; the lowest answerable best passage scored +0.5.
# - accurate: -3.0. "What is the boiling point of liquid nitrogen?" over The Odyssey
#   scored -4.37, the highest of 14 off-library questions, and must read low; "are
#   they keeping livestock or dogs anywhere" over The Time Machine, its answer ranked
#   first, scored -2.83 and must read high. At 0, half of 119 answerable questions
#   read low.
RELEVANT_LOGIT: dict[RerankChoice, float] = {STANDARD: 0.0, ACCURATE: -3.0}


def relevant_logit(repo_id: str | None) -> float:
    """The threshold for logits scored by *repo_id*; the standard one for any other."""
    for choice in _SPEC_KEY:
        if spec(choice).repo_id == repo_id:
            return RELEVANT_LOGIT[choice]
    return RELEVANT_LOGIT[STANDARD]


def spec(choice: RerankChoice) -> model_prefetch.ModelSpec:
    found = model_prefetch.spec_for(_SPEC_KEY[choice])
    if found is None:  # unreachable: both keys are in `model_prefetch.specs()`
        raise LookupError(_SPEC_KEY[choice])
    return found


def _choice_file() -> Path:
    # Beside the weights, like the dictation choice: a machine's models serve every library.
    return model_prefetch.models_root() / "rerank_model"


def chosen() -> RerankChoice:
    try:
        text = _choice_file().read_text().strip()
    except OSError:
        return STANDARD
    return ACCURATE if text == ACCURATE else STANDARD


def choose(choice: RerankChoice) -> None:
    path = _choice_file()
    if choice == STANDARD:
        path.unlink(missing_ok=True)
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(choice)


def active_spec() -> model_prefetch.ModelSpec:
    """The model that reranks now. Reads the disk: call off the event loop (I-2)."""
    wanted = spec(chosen())
    if wanted.key != _SPEC_KEY[STANDARD] and model_prefetch.is_cached(wanted):
        return wanted
    return spec(STANDARD)


# Components: "reranker" is Answer ranking, whichever model is in use, and
# "reranker:<choice>" installs and switches to one model.
COMPONENT_ID = "reranker"
_CHOICE_PREFIX = f"{COMPONENT_ID}:"


def from_component_id(component_id: str) -> RerankChoice | None:
    """Which reranker a `reranker:<choice>` component names, else None."""
    if not component_id.startswith(_CHOICE_PREFIX):
        return None
    name = component_id[len(_CHOICE_PREFIX) :]
    return name if name in TRADE_OFFS else None


def component_spec(component_id: str) -> model_prefetch.ModelSpec | None:
    """The weights a reranker component stands for; None for any other component.

    Answer ranking is the model in use, so a learner on the accurate model sees it
    installed, and its Remove button removes what is in use. Reads the disk.
    """
    if component_id == COMPONENT_ID:
        return active_spec()
    choice = from_component_id(component_id)
    return spec(choice) if choice is not None else None


def component_fields(choice: RerankChoice) -> dict:
    """What a `reranker:<choice>` component says about itself."""
    return {
        "id": f"{_CHOICE_PREFIX}{choice}",
        "label": f"{choice.capitalize()} answer ranking",
        "description": TRADE_OFFS[choice],
        "kind": "hf_model",
        "ref": spec(choice).repo_id,
        "size_bytes": spec(choice).size_bytes,
        "licence": "See the model's own licence",
    }


def installed(component_id: str) -> None:
    """Switch to the reranker a component names, once its weights are on disk.

    Called only after a successful download, so a failed one keeps the reranker
    that was working.
    """
    if (choice := from_component_id(component_id)) is not None:
        choose(choice)


def switch_if_present(component_id: str) -> bool:
    """Choosing a reranker already on disk is a switch, not a download. Reads the disk."""
    choice = from_component_id(component_id)
    if choice is None or not model_prefetch.is_cached(spec(choice)):
        return False
    choose(choice)
    return True


def forget(removed: model_prefetch.ModelSpec) -> None:
    """After a model's weights are removed: back to standard if it was the accurate one."""
    if removed.key == _SPEC_KEY[ACCURATE]:
        choose(STANDARD)


def choices() -> list[dict]:
    """Each reranker answer ranking can use. Reads the disk: call off the loop (I-2)."""
    selected = chosen()
    return [
        {
            "model": name,
            "repo_id": spec(name).repo_id,
            "size_bytes": spec(name).size_bytes,
            "trade_off": trade_off,
            "recommended": name == STANDARD,
            "selected": name == selected,
            "installed": model_prefetch.is_cached(spec(name)),
        }
        for name, trade_off in TRADE_OFFS.items()
    ]
