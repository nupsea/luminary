"""Corpus-vocab spell correction: corrects out-of-vocab domain terms only."""

import sqlite3

from app.services import query_spellcorrect as sc


def _with_vocab(monkeypatch, vocab: dict[str, int]):
    monkeypatch.setattr(sc, "_get_vocab", lambda: (vocab, sc._letters(vocab)))


def test_corrects_typoed_proper_noun(monkeypatch):
    _with_vocab(monkeypatch, {"ithaca": 40, "king": 200, "who": 500, "the": 900})
    # the smoking-gun case: "Itaca" -> "Ithaca", capitalization preserved
    assert sc.correct_query("who is the king of Itaca?") == "who is the king of Ithaca?"


def test_leaves_in_vocab_and_short_and_unknown_tokens(monkeypatch):
    _with_vocab(monkeypatch, {"ithaca": 40, "penelope": 10})
    # in-vocab unchanged; <4 chars untouched; no e-d-1 candidate -> unchanged
    assert sc.correct_query("Penelope and the cat zzzzq") == "Penelope and the cat zzzzq"


def test_frequency_breaks_ties(monkeypatch):
    # "wold" is e-d-1 from both "world" and "would"; pick the more frequent
    _with_vocab(monkeypatch, {"world": 100, "would": 5})
    assert sc.correct_query("hello wold") == "hello world"


def test_empty_vocab_is_noop(monkeypatch):
    _with_vocab(monkeypatch, {})
    assert sc.correct_query("Itaca") == "Itaca"


def test_edits1_contains_insertion():
    # "itaca" -> "ithaca" is an insertion of 'h'
    assert "ithaca" in sc._edits1("itaca")


def test_an_accented_word_is_one_word_and_is_left_alone(monkeypatch):
    _with_vocab(monkeypatch, {"incontrôlable": 3, "table": 50, "tête": 9})
    # An ASCII class read "incontr" + "lable" and turned "lable" into "table" (#444).
    assert sc.correct_query("incontrôlable, la tête") == "incontrôlable, la tête"
    # The corpus's own accented letters are edits too.
    assert sc.correct_query("incontrolable") == "incontrôlable"


def test_a_word_in_another_script_is_never_corrected(monkeypatch):
    _with_vocab(monkeypatch, {"москва": 4, "моска": 90})
    assert sc.correct_query("Москва") == "Москва"


def _library(tmp_path, monkeypatch, *texts: str) -> sqlite3.Connection:
    con = sqlite3.connect(tmp_path / "luminary.db")
    con.execute("CREATE TABLE chunks (id TEXT PRIMARY KEY, text TEXT)")
    for i, text in enumerate(texts):
        con.execute("INSERT INTO chunks VALUES (?, ?)", (f"c{i}", text))
    con.commit()
    monkeypatch.setattr(sc, "library_root", lambda: tmp_path)
    monkeypatch.setattr(sc, "_vocabs", {})
    return con


def test_a_new_books_words_are_known_at_its_first_question(tmp_path, monkeypatch):
    con = _library(tmp_path, monkeypatch, "the king of Ithaca came home")
    assert sc.correct_query("who ruled Itaca?") == "who ruled Ithaca?"

    # A book that spells it so arrives; its readers' questions keep their word at once,
    # where a ten-minute cache "corrected" them into the other book's (#444).
    con.execute("INSERT INTO chunks VALUES ('c9', 'Itaca, isola di Itaca')")
    con.commit()
    assert sc.correct_query("who ruled Itaca?") == "who ruled Itaca?"

    con.execute("DELETE FROM chunks WHERE id = 'c9'")
    con.commit()
    assert sc.correct_query("who ruled Itaca?") == "who ruled Ithaca?"
    con.close()


def test_the_vocab_is_read_once_while_the_chunks_are_unchanged(tmp_path, monkeypatch):
    _library(tmp_path, monkeypatch, "the king of Ithaca").close()
    builds = []
    real = sc._build_vocab
    monkeypatch.setattr(sc, "_build_vocab", lambda con: builds.append(1) or real(con))

    for _ in range(3):
        sc.correct_query("Itaca")
    assert builds == [1]


def test_a_library_without_a_database_corrects_nothing(tmp_path, monkeypatch):
    monkeypatch.setattr(sc, "library_root", lambda: tmp_path / "missing")
    monkeypatch.setattr(sc, "_vocabs", {})
    assert sc.correct_query("Itaca") == "Itaca"
