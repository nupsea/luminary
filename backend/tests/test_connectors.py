"""Connectors as separate processes (#435): install from a folder, claim a link, fetch, ingest."""

from __future__ import annotations

import ast
import asyncio
import io
import json
import os
import sys
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from httpx import ASGITransport, AsyncClient

from app.main import app
from app.models import DocumentModel
from app.services import connectors
from app.services.connector_runner import ConnectorFailed, ConnectorTimeout, call
from app.services.ingestion_jobs import get_ingestion_jobs
from app.services.parser import DocumentParser
from tests.connector_fixture import BUILD_ENV, SDK, SECRET, install, write_fixture


@pytest.fixture(scope="module")
def installed(tmp_path_factory):
    """The fixture connector, signed in: its links need the token (`test_connector_routes`)."""
    root = tmp_path_factory.mktemp("connectors")
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(connectors, "connectors_root", lambda: root)
        # A provider key as Docker's .env sets it: the install must not hand it on (#560).
        mp.setenv("OPENAI_API_KEY", "sk-fixture")
        connector = install(tmp_path_factory, root, "fixture-source", "FixtureSource")
        connectors.save_credentials("fixture-source", {"token": SECRET})
        yield connector


def test_a_connectors_build_step_sees_none_of_the_backends_keys(installed):
    record = json.loads(
        (connectors.connectors_root() / "fixture-source" / "connector.json").read_text()
    )
    seen = json.loads((Path(record["folder"]) / BUILD_ENV).read_text())
    assert "OPENAI_API_KEY" in os.environ
    assert not [k for k in seen if k.endswith("_API_KEY")]
    assert "PATH" in seen


def test_a_windows_build_finds_its_compiler_and_no_ssh_agent(monkeypatch, tmp_path):
    """An sdist with a C extension needs vswhere's ProgramFiles(x86); the agent is a credential."""
    monkeypatch.setenv("ProgramFiles(x86)", r"C:\Program Files (x86)")
    monkeypatch.setenv("PATHEXT", ".COM;.EXE")
    monkeypatch.setenv("SSH_AUTH_SOCK", "/tmp/agent.sock")
    monkeypatch.setenv("GIT_ASKPASS", "/usr/bin/askpass")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-backend-secret")

    env = connectors._install_env(tmp_path)

    assert env["ProgramFiles(x86)"] == r"C:\Program Files (x86)" and env["PATHEXT"] == ".COM;.EXE"
    assert not {"SSH_AUTH_SOCK", "GIT_ASKPASS", "OPENAI_API_KEY"} & env.keys()


def test_install_records_what_the_connector_describes(installed):
    assert installed.name == "fixture-source"
    assert installed.description["terms"]["url"] == "https://fixture.example/terms"
    record = json.loads(
        (connectors.connectors_root() / "fixture-source" / "connector.json").read_text()
    )
    assert record["entry"] == "fixture_source:FixtureSource"
    assert connectors.connector_for_url("https://fixture.example/book").name == "fixture-source"
    assert connectors.connector_for_url("https://elsewhere.example/fixture.example/") is None


def test_a_folder_must_declare_exactly_one_connector(tmp_path):
    folder = write_fixture(tmp_path / "src", entry_points="")
    with pytest.raises(connectors.ConnectorInstallFailed, match="declares 0"):
        asyncio.run(connectors.install_from_folder(folder))


@pytest.mark.parametrize(
    ("description", "message"),
    [
        ({"name": "other"}, "describe names the connector 'other'"),
        (
            {"name": "x", "terms": {"statement": "s", "url": "http://x"}},
            "does not state its source",
        ),
        (
            {
                "name": "x",
                "terms": {"statement": "s", "url": "https://x/t"},
                "url_prefixes": [".*"],
            },
            "which is not a URL prefix",
        ),
        (
            {"name": "x", "terms": {"statement": "s", "url": "https://x/t"}, "media": ["video"]},
            "x writes 'video'",
        ),
        (
            {"name": "x", "terms": {"statement": "s", "url": "https://x/t"}, "tools": ["curl"]},
            "x runs 'curl'",
        ),
        (
            {
                "name": "x",
                "terms": {"statement": connectors.PLACEHOLDER_TERMS, "url": "https://x/t"},
            },
            "still carries the template's placeholder terms",
        ),
    ],
)
def test_a_description_is_checked_before_it_is_recorded(description, message):
    with pytest.raises(connectors.ConnectorInstallFailed, match=message):
        connectors._check_description("x", description)


async def test_credentials_reach_the_connector_only_in_its_request(
    installed, monkeypatch, tmp_path
):
    monkeypatch.setenv("OPENAI_API_KEY", "sk-backend-secret")
    await call(
        installed, "fetch", input={"url": "https://fixture.example/env"}, dest=str(tmp_path / "f"),
        credentials=connectors.load_credentials("fixture-source"),
    )  # fmt: skip
    seen = json.loads((tmp_path / "f" / "sections" / "seen.md").read_text(encoding="utf-8"))
    assert seen["token"] == SECRET
    assert SECRET not in json.dumps(seen["argv"])
    assert SECRET not in json.dumps(seen["env"])
    assert "OPENAI_API_KEY" not in seen["env"]
    if sys.platform != "win32":
        stored = connectors.connectors_root() / "fixture-source" / "credentials.json"
        assert stored.stat().st_mode & 0o777 == 0o600


async def _ingest_link(url: str, monkeypatch, installed) -> tuple[str, AsyncMock]:
    ingested = AsyncMock()
    monkeypatch.setattr("app.workflows.connector_ingestion.run_ingestion", ingested)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post("/documents/ingest-url", json={"url": url})
    assert resp.status_code == 200, resp.text
    doc_id = resp.json()["document_id"]
    await get_ingestion_jobs().get(doc_id)
    return doc_id, ingested


async def test_a_claimed_link_is_fetched_stored_and_ingested(installed, test_db, monkeypatch):
    _, factory, tmp_path = test_db
    doc_id, ingested = await _ingest_link("https://fixture.example/book", monkeypatch, installed)

    stored = tmp_path / "raw" / f"{doc_id}.bundle"
    async with factory() as session:
        doc = await session.get(DocumentModel, doc_id)
    assert (doc.title, doc.source_url, doc.file_path) == (
        "Fixture Systems",
        "https://fixture.example/book",
        str(stored),
    )
    ingested.assert_awaited_once_with(doc_id, str(stored), "epub")
    sections = DocumentParser().parse(stored, doc.format).sections
    assert [s.heading for s in sections] == ["Storage", "Replication"]
    assert sorted(p.name for p in (tmp_path / "raw").iterdir()) == [stored.name]


@pytest.mark.parametrize(
    ("kind", "message"),
    [
        ("crash", "fixture-source: fixture-source exited with code 3 before answering"),
        ("auth", "fixture-source: Sign in to Fixture again."),
    ],
)
async def test_a_failed_fetch_marks_the_document_and_stores_nothing(
    installed, test_db, monkeypatch, kind, message
):
    _, factory, tmp_path = test_db
    doc_id, ingested = await _ingest_link(f"https://fixture.example/{kind}", monkeypatch, installed)

    async with factory() as session:
        doc = await session.get(DocumentModel, doc_id)
    assert doc.stage == "error"
    assert doc.error_message.startswith(message)
    ingested.assert_not_called()
    assert list((tmp_path / "raw").iterdir()) == []


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    # A zombie still answers kill(0); it has exited, so it counts as stopped.
    try:
        return os.waitpid(pid, os.WNOHANG) == (0, 0)
    except ChildProcessError:
        return True


@pytest.mark.skipif(
    sys.platform == "win32", reason="process groups are POSIX; Windows uses taskkill"
)
async def test_a_timeout_stops_the_connector_and_what_it_started(installed, tmp_path):
    dest = tmp_path / "fetch"
    with pytest.raises(ConnectorTimeout, match="did not answer within 3s"):
        await call(
            installed, "fetch", input={"url": "https://fixture.example/hang"}, dest=str(dest),
            timeout_s=3,
        )  # fmt: skip
    connector_pid, child_pid = map(int, (dest / "pids").read_text().split())
    await asyncio.sleep(0.5)
    assert not _alive(connector_pid)
    assert not _alive(child_pid)


async def test_an_unanswered_request_is_a_failure_not_a_hang(installed, tmp_path):
    broken = installed.__class__(
        name="fixture-source", python=installed.python, entry="fixture_source:Missing",
        description=installed.description,
    )  # fmt: skip
    with pytest.raises(ConnectorFailed, match="AttributeError"):
        await call(broken, "describe")


async def test_a_connector_document_is_reimported_from_its_bundle(installed, test_db, monkeypatch):
    doc_id, _ = await _ingest_link("https://fixture.example/book", monkeypatch, installed)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post(f"/documents/{doc_id}/reparse", json={"confirm": False})
    # A book with a URL, but its own stored source: never re-fetched as a web article.
    assert resp.json()["source"] == "file"


# --- the SDK itself ---------------------------------------------------------------------------


def test_the_sdk_imports_only_the_standard_library():
    """Never `app`, and never a package: an AGPL dependency would reach every connector."""
    own = {"luminary_source_sdk"}
    for path in (SDK / "src" / "luminary_source_sdk").rglob("*.py"):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Import):
                roots = [a.name.split(".")[0] for a in node.names]
            elif isinstance(node, ast.ImportFrom) and node.level == 0:
                roots = [(node.module or "").split(".")[0]]
            else:
                continue
            for root in roots:
                assert root in own or root in sys.stdlib_module_names, f"{path.name} imports {root}"
    pyproject = (SDK / "pyproject.toml").read_text(encoding="utf-8")
    assert "dependencies = []" in pyproject


def test_the_sdk_declares_what_the_core_accepts(sdk):
    for name in ("MEDIA", "TOOLS", "PROTOCOL_VERSIONS", "OPS", "INPUT_KINDS", "PLACEHOLDER_TERMS"):
        assert getattr(sdk.protocol, name) == getattr(connectors, name), name


@pytest.fixture
def sdk(monkeypatch):
    monkeypatch.syspath_prepend(str(SDK / "src"))
    import luminary_source_sdk

    return luminary_source_sdk


def test_what_the_sdk_writes_the_core_stores(sdk, tmp_path):
    from app.services.source_bundle import store_bundle

    writer = sdk.BundleWriter(tmp_path / "out")
    writer.add_section("one", "Storage", markdown="A log is an append-only sequence of records.")
    cover = writer.add_asset("cover.jpg", b"\xff\xd8cover")
    writer.finish(
        connector=("fixture", "0.1.0"),
        title="Fixture Systems",
        terms=sdk.Terms("Fixture pages may be downloaded.", "https://fixture.example/terms"),
        cover=cover,
    )
    manifest = store_bundle(tmp_path / "out", tmp_path / "raw" / "doc.bundle")
    assert (manifest.title, manifest.cover, manifest.sections[0].file) == (
        "Fixture Systems",
        "assets/cover.jpg",
        "sections/one.md",
    )


def test_the_sdk_refuses_a_path_that_leaves_the_bundle(sdk, tmp_path):
    writer = sdk.BundleWriter(tmp_path / "out")
    with pytest.raises(sdk.BundleError, match="not a safe path"):
        writer.add_asset("../outside.png", b"x")


# --- protocol 2 (#541) ------------------------------------------------------------------------

_V2 = {"name": "x", "terms": {"statement": "s", "url": "https://x/t"}}


@pytest.mark.parametrize(
    ("description", "message"),
    [
        ({**_V2, "protocol": 3}, "speaks protocol 3"),
        ({**_V2, "protocol": 2, "source": {"kind": "ftp"}}, "x reads from 'ftp'"),
        ({**_V2, "protocol": 1, "source": {"kind": "folder"}}, "which needs protocol 2"),
    ],
)
def test_a_protocol_or_source_this_luminary_cannot_serve_is_refused(description, message):
    with pytest.raises(connectors.ConnectorInstallFailed, match=message):
        connectors._check_description("x", description)


def test_a_description_from_before_protocol_2_still_installs():
    connectors._check_description("x", dict(_V2))
    connectors._check_description("x", {**_V2, "protocol": 2, "source": {"kind": "folder"}})


def test_install_records_the_protocol_it_was_described_with(installed):
    assert installed.description["protocol"] == 2
    assert installed.description["source"]["kind"] == "url"


_LISTING_SOURCE = """
from luminary_source_sdk import Connector, Description, Item, Listing, Source, Terms

class Notebooks(Connector):
    def describe(self):
        return Description(
            name="notebooks", version="0.1.0", licence="Apache-2.0",
            terms=Terms("Reads files the user picked.", "https://example.org/terms"),
            source=Source(kind="folder", patterns=["*.note"]),
        )

    def list_items(self, config, credentials, cursor):
        return Listing(items=[Item(item_id="a.note", version="v1", title=config["folder"])],
                       cursor=None, complete=True)
"""


def _serve(sdk, tmp_path, monkeypatch, request: dict) -> dict:
    (tmp_path / "notebooks_fixture.py").write_text(_LISTING_SOURCE, encoding="utf-8")
    monkeypatch.syspath_prepend(str(tmp_path))
    from luminary_source_sdk.serve import handle

    out = io.StringIO()
    handle(json.dumps(request), "notebooks_fixture:Notebooks", out)
    return json.loads(out.getvalue().splitlines()[-1])


def test_a_protocol_2_sdk_answers_protocol_1_and_lists_only_under_2(sdk, tmp_path, monkeypatch):
    described = _serve(sdk, tmp_path, monkeypatch, {"protocol": 1, "op": "describe"})
    assert described["data"]["source"] == {
        "kind": "folder",
        "patterns": ["*.note"],
        "max_file_bytes": None,
    }
    request = {"op": "list", "input": {"config": {"folder": "/notes"}, "cursor": None}}
    listed = _serve(sdk, tmp_path, monkeypatch, {"protocol": 2, **request})
    assert listed["data"] == {
        "items": [{"item_id": "a.note", "version": "v1", "title": "/notes", "updated": None}],
        "cursor": None,
        "complete": True,
    }
    refused = _serve(sdk, tmp_path, monkeypatch, {"protocol": 1, **request})
    assert refused == {"event": "error", "code": "internal", "message": "unknown op 'list'"}
    unknown = _serve(sdk, tmp_path, monkeypatch, {"protocol": 3, "op": "describe"})
    assert unknown["message"] == "protocol 3 is not supported"


def test_a_url_connector_lists_nothing(sdk):
    with pytest.raises(sdk.ConnectorError, match="takes a link"):
        sdk.Connector().list_items({}, {}, None)
