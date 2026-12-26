"""I-90: a Markdown file keeps the headings and fenced blocks its author wrote."""

import pytest

from app.services.parser import DocumentParser
from app.services.source_text import normalise

FENCE = "`" * 3
DIAGRAM = f"{FENCE}mermaid\nflowchart LR\n  A[Read] --> B[(Store)]\n{FENCE}"


def _parse(tmp_path, text: str):
    f = tmp_path / "note.md"
    f.write_text(text, encoding="utf-8")
    return DocumentParser().parse(f, "md")


def _body(doc) -> str:
    return "\n".join(s.text for s in doc.sections)


def _numbered(n: int) -> str:
    return "".join(f"{i}. Explain how part {i} of the system fails.\n" for i in range(1, n + 1))


def test_a_numbered_list_never_outranks_authored_headings(tmp_path):
    """Twenty quiz items counted in order and beat the headings, so the document was cut at
    the list items and everything above them became one untitled section."""
    chapters = "".join(
        f"## {i}. Topic {i}\n\n{'Prose about it. ' * (40 * i)}\n\n" for i in range(1, 8)
    )
    doc = _parse(
        tmp_path,
        f"# Guide\n\nOpening prose.\n\n{chapters}"
        f"## Questions\n\n{_numbered(10)}\n## Answers\n\n{_numbered(10)}",
    )

    assert [s.heading for s in doc.sections] == [
        "Guide",
        *(f"{i}. Topic {i}" for i in range(1, 8)),
        "Questions",
        "Answers",
    ]
    assert doc.sections[-1].text.count("\n") == 9


def test_headings_are_counted_over_the_whole_file_not_a_window(tmp_path):
    """The probe window starts 5,000 characters in, which can be inside a code block."""
    listing = f"{FENCE}python\n" + "# a comment\nx = 1\n" * 400 + FENCE
    doc = _parse(
        tmp_path,
        f"# One\n\n{listing}\n\n# Two\n\n{_numbered(12)}\n{'Long prose. ' * 900}\n\n"
        "# Three\n\nEnd.",
    )

    assert [s.heading for s in doc.sections] == ["One", "Two", "Three"]


def test_a_list_under_a_lone_title_is_a_list(tmp_path):
    doc = _parse(tmp_path, f"# Ten rules\n\nOpening prose.\n\n{_numbered(10)}\n{DIAGRAM}\n")

    assert [s.heading for s in doc.sections] == ["Ten rules"]
    assert DIAGRAM in doc.sections[0].text


@pytest.mark.parametrize(
    "before, headings",
    [
        ("Some prose first.\n\n", [""]),
        ("# Only title\n\nIntro.\n\n", ["Only title"]),
        ("---\ntitle: Note\ntags: x\n---\n\n# Only title\n\nIntro.\n\n", ["Only title"]),
        ("First\n=====\n\nIntro.\n\nSecond\n------\n\n", ["First", "Second"]),
        ("Title line\n\n", [""]),
    ],
    ids=["no-heading", "one-heading", "front-matter", "underlined", "diagram-only"],
)
def test_a_file_with_few_headings_keeps_its_blocks(tmp_path, before, headings):
    """The fallback rebuilt bodies from inline text: no diagram, code, list marker or table."""
    rest = f"{DIAGRAM}\n\n- item one\n- item two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n"
    doc = _parse(tmp_path, before + rest)

    assert [s.heading for s in doc.sections] == headings
    for block in (DIAGRAM, "- item one\n- item two", "|---|---|"):
        assert block in _body(doc)


def test_crlf_line_endings_keep_the_diagram(tmp_path):
    f = tmp_path / "windows.md"
    f.write_bytes(f"# Title\n\nIntro.\n\n{DIAGRAM}\n".replace("\n", "\r\n").encode())

    assert DIAGRAM in DocumentParser().parse(f, "md").sections[0].text


def test_a_diagram_above_the_first_heading_is_kept(tmp_path):
    """Its lines are short, so it read as the title line and nav bar that are dropped there."""
    parts = "".join(f"## Part {n}\n\nBody {n}.\n\n" for n in range(1, 4))
    doc = _parse(tmp_path, f"{DIAGRAM}\n\n{parts}")

    assert doc.sections[0].heading == ""
    assert DIAGRAM in doc.sections[0].text


def test_repeated_lines_inside_a_fence_are_not_page_furniture(tmp_path):
    """Diagrams that share nodes lost every copy but the first to the scrape cleanup."""
    diagrams = [
        f"{FENCE}mermaid\nflowchart LR\nA[Read] --> B[Merge]\nB --> C[(Store)]\nC --> D{n}\n{FENCE}"
        for n in range(1, 5)
    ]
    doc = _parse(
        tmp_path, "# Guide\n\n" + "\n\n".join(f"## View {n}\n\n{d}" for n, d in enumerate(diagrams))
    )

    for diagram in diagrams:
        assert diagram in _body(doc)


def test_a_stray_fence_does_not_protect_furniture():
    nav = "Home\nAbout\nContact"
    text = f"{FENCE}\n" + "\n".join(f"{nav}\nArticle {n} prose." for n in range(4))

    assert normalise(text).count("Home") == 1


def test_a_transcript_with_a_title_still_reads_as_a_transcript(tmp_path):
    turns = "\n".join(f"{('Alice', 'Bob')[i % 2]}: This is message {i}." for i in range(40))

    assert _parse(tmp_path, f"# Standup\n\n{turns}").structure_type == "chat"


_NOT_FRONT_MATTER = (
    "---\nNote: this draft covers the second half.\n\nIt keeps its own paragraphs, which say "
    "something.\n\n---\n\n"
)


def test_a_rule_then_a_note_is_not_front_matter(tmp_path):
    """Any `---` then `Word:` line read as YAML up to the next rule, and the text went."""
    doc = _parse(tmp_path, f"{_NOT_FRONT_MATTER}# Only title\n\nIntro.\n")

    assert "It keeps its own paragraphs" in _body(doc)


@pytest.mark.parametrize(
    "front, kept",
    [
        (
            "---\ntitle: Note\ndescription: What this note covers, said in a sentence.\n"
            "tags:\n  - a\n---\n\n",
            "description:",
        ),
        (_NOT_FRONT_MATTER, "It keeps its own paragraphs"),
    ],
    ids=["yaml", "rule-and-note"],
)
def test_front_matter_is_read_the_same_with_many_headings(tmp_path, front, kept):
    """The three-heading path never stripped front matter; the fallback did."""
    chapters = "".join(f"## Part {n}\n\n{'Prose about it. ' * 20}\n\n" for n in range(1, 5))
    doc = _parse(tmp_path, front + chapters)

    assert len(doc.sections) >= 4
    assert (kept in _body(doc)) == (kept != "description:")
