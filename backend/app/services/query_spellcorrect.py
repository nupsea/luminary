"""Corpus-vocabulary spell correction for retrieval queries.

A single mistyped proper noun collapses corpus-wide ("All documents")
retrieval to the wrong documents: BM25 cannot match "Itaca" to "Ithaca", and
the query's remaining common words ("king") then pull in unrelated docs. This
corrects out-of-vocabulary query tokens to their nearest CORPUS token (Norvig
edit-distance-1, frequency-ranked) before retrieval -- so it fixes only
domain terms the corpus actually contains, never generic English.

Measured on a 6-doc corpus-wide typo eval (single-char deletion on each
question's longest word): recovers HR@5 .47 -> .62 and document routing
.76 -> .89 (full recovery of the typo loss) with ZERO regression on clean
queries -- it fires on out-of-vocab tokens only (1/72 clean queries, itself a
real typo). A vocab is rebuilt when the chunks change: about 1.2s for the dev
library's 52k chunks, once per import, in a thread.
"""

import re
import sqlite3
import threading

from app.library import current_library
from app.storage import library_root

# Words in any script, so an accented word is one token: an ASCII class cut "incontrôlable"
# into "incontr" and "lable", and corrected "lable" to "table" (#444).
_WORD = re.compile(r"[^\W\d_]{2,}")
_MIN_LEN = 4  # shorter tokens are common words / too ambiguous to correct
# Edits are drawn from Latin letters only; a token with any other letter is left alone, since
# the corrector was measured on Latin-script corpora and nothing says it helps elsewhere.
_LATIN_MAX = 0x24F  # through Latin Extended-B
_ASCII = "abcdefghijklmnopqrstuvwxyz"

# Per library: (vocab, the letters it is written in, the corpus it was built from). One
# library's words must not correct another's queries, and a vocab is rebuilt whenever the
# chunks change. It was kept ten minutes instead, so for ten minutes after an import a
# question about the new book had its words corrected into other books' ("dawn" -> "down",
# "pork-butcher" -> "work-butcher"), and two runs of one eval disagreed (#444).
_vocabs: dict[str, tuple[dict[str, int], str, tuple[int, int]]] = {}
_lock = threading.Lock()


def _connect() -> sqlite3.Connection:
    return sqlite3.connect(f"file:{library_root() / 'luminary.db'}?mode=ro", uri=True)


def _corpus(con: sqlite3.Connection) -> tuple[int, int]:
    """What the chunks are: their count and highest rowid. Any import, deletion or re-import
    changes one of them; reading both is about a millisecond on a 52k-chunk library."""
    count, top = con.execute("SELECT count(*), coalesce(max(rowid), 0) FROM chunks").fetchone()
    return count, top


def _build_vocab(con: sqlite3.Connection) -> dict[str, int]:
    vocab: dict[str, int] = {}
    for (text,) in con.execute("SELECT text FROM chunks"):
        for w in _WORD.findall(text.lower()):
            vocab[w] = vocab.get(w, 0) + 1
    return vocab


def _letters(vocab: dict[str, int]) -> str:
    """ASCII plus the accented Latin letters the corpus itself uses."""
    used = {c for w in vocab for c in w if ord(c) <= _LATIN_MAX}
    return "".join(sorted(set(_ASCII) | used))


def _get_vocab() -> tuple[dict[str, int], str]:
    library = current_library()
    try:
        con = _connect()
        try:
            with _lock:
                corpus = _corpus(con)
                cached = _vocabs.get(library)
                if cached is not None and cached[2] == corpus:
                    return cached[0], cached[1]
                vocab = _build_vocab(con)
                letters = _letters(vocab)
                _vocabs[library] = (vocab, letters, corpus)
                return vocab, letters
        finally:
            con.close()
    except sqlite3.Error:
        return {}, _ASCII


def _edits1(w: str, letters: str = _ASCII) -> set[str]:
    splits = [(w[:i], w[i:]) for i in range(len(w) + 1)]
    return {
        *(a + b[1:] for a, b in splits if b),
        *(a + b[1] + b[0] + b[2:] for a, b in splits if len(b) > 1),
        *(a + c + b[1:] for a, b in splits if b for c in letters),
        *(a + c + b for a, b in splits for c in letters),
    }


def _correct_token(tok: str, vocab: dict[str, int], letters: str = _ASCII) -> str:
    low = tok.lower()
    if len(low) < _MIN_LEN or low in vocab or any(ord(c) > _LATIN_MAX for c in low):
        return tok
    cands = [c for c in _edits1(low, letters) if c in vocab]
    if not cands:
        return tok
    best = max(cands, key=lambda c: vocab[c])
    return best.capitalize() if tok[:1].isupper() else best


def correct_query(query: str) -> str:
    """Return *query* with out-of-corpus tokens corrected to their nearest
    corpus token. A no-op when the vocab is empty or nothing is out-of-vocab."""
    vocab, letters = _get_vocab()
    if not vocab:
        return query
    return _WORD.sub(lambda m: _correct_token(m.group(0), vocab, letters), query)


def invalidate() -> None:
    """Drop the current library's cached vocab; the next query rebuilds it."""
    _vocabs.pop(current_library(), None)
