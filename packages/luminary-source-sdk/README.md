# luminary-source-sdk

Write a connector: a small program that fetches content from one source into a Luminary
**source bundle**. Luminary does everything after the fetch, so a connector never decides what
a citation points at.

Standard library only, Apache-2.0.

## Start

    luminary-connector new my-source        # a project: connector, test, pyproject.toml
    cd my-source && uv run pytest
    uv run luminary-connector run luminary_my_source:MySource fetch --url https://... --dest out/
    uv run luminary-connector validate out/   # what Luminary would refuse

No Luminary checkout is needed until the conformance kit's import check (below).

The template subclasses `bases.UrlConnector`: `describe` comes from class attributes (`NAME`,
`VERSION`, `TERMS`, `URL_PREFIXES`, ...), `claimed_url(input)` refuses a link the connector does
not take, and `self.finish(bundle, title=...)` stamps the name, version and terms. The helpers
the published connectors each wrote for themselves:

| Module | Gives |
|---|---|
| `client.PoliteClient` | GET with a named user agent, a delay between requests, retries on a dropped connection; 401 is an `auth` error, other refusals `source`. A login in `headers=` follows a redirect only within its scheme, host and port, and no redirect leaves https for http |
| `pages.main_html` | a page's `<title>` and the inside of its `<main>` |
| `progress.Progress` | a fraction that never goes back as more work is found |
| `testing.serve_pages` | a local web server for a connector's tests |
| `bases.FolderConnector` | a connector for files in a folder the user picked; provisional until Luminary's folder source lands |

## A connector

```python
from luminary_source_sdk import Connector, Description, Terms

TERMS = Terms(statement="What the source's own terms page says about this use.",
              url="https://example.com/terms")

class Example(Connector):
    def describe(self):
        return Description(name="example", version="0.1.0", licence="Apache-2.0", terms=TERMS,
                           url_prefixes=["https://example.com/docs/"])

    def fetch(self, input, credentials, bundle, report):
        bundle.add_section("intro", "Introduction", html="<h1>Introduction</h1><p>...</p>")
        report(1.0, "downloading")
        bundle.finish(connector=("example", "0.1.0"), title="Example docs", terms=TERMS,
                      source_url=input["url"])
```

A connector that writes audio declares it, and names any host tool it runs:

```python
Description(..., label="Example talks", media=["youtube"], tools=["ffmpeg"])
```

Luminary checks before a fetch that it can transcribe what the connector writes and that it
has each tool, so a link is refused with what to install rather than after a long download.
It passes each tool's path in the fetch input as `input["tools"]["ffmpeg"]`, since the bundled
app's `PATH` may not reach it. `bundle.add_asset_file(name, path)` moves a large file into the
bundle without reading it into memory; an audio bundle's manifest carries
`media: {"kind": "youtube", "url", "audio", "captions"}`, and its `description` and `chapters`
prime the transcript's vocabulary.

`finish(labels=[...])` names the library tags the document carries, applied as a user's own
tags are; `tags` are the source's own subject tags, which only prime vocabulary.

Luminary draws the connector's screens from `describe`: a settings card, a sign-in form of its
`credentials` fields (`multiline=True` for a pasted block), and its `inputs` beside the link in
the upload dialog. Two optional methods fill them in:

- `check(credentials)` returns an `Account`: whether a sign-in works, before Luminary stores it.
- `preview(input, credentials)` returns a `Preview`: what the link is, and `Choice`s of `Option`s
  (a chapter list, a caption track). Set `Description.preview=True`. The user's picks reach
  `fetch` as `input[choice.field]`, a list when `multiple`.

A connector that reads a folder or an account rather than a pasted link sets
`Description(source=Source(kind="folder", patterns=["*.note"]))` and implements
`list_items(config, credentials, cursor)`, returning a `Listing` of `Item`s, each with a stable
`item_id` and a `version` that changes when the item does. This is protocol 2 and provisional:
Luminary calls it once the folder source lands (#459).

Name it in the connector's `pyproject.toml`:

```toml
[project]
dependencies = ["luminary-source-sdk"]

[project.entry-points."luminary.connectors"]
example = "example_connector:Example"
```

Until the SDK is on PyPI, depend on it from the Luminary repository:

```toml
[tool.uv.sources]
luminary-source-sdk = { git = "https://github.com/nupsea/luminary", subdirectory = "packages/luminary-source-sdk" }
```

## How Luminary runs it

One process per request, `python -I -m luminary_source_sdk.serve <entry point>`. The protocol
is in `protocol.py`: one request line on stdin, event lines on stdout. Credentials arrive only
in the request, the environment is cut down to what a network fetch needs, and anything the
connector prints goes to stderr, which Luminary logs. A fetch writes only into the directory
Luminary names, and Luminary validates the bundle again when it stores it:
`schema/source-bundle.schema.json` is the format.

`luminary_source_sdk.testing.run(entry, op, ...)` runs a request in-process, the same way, for
a connector's own tests.

## Conformance

`python -m luminary_source_sdk.conformance package.module:Class truth.json --luminary <backend>`
checks a fetch against a table of contents you wrote down from the source. It checks pages
found, their order, empty sections, navigation text left in, the description, and an import
through Luminary's own importer. `docs/connectors.md` in the Luminary repository has the
ground-truth format and the catalogue's review checklist.

## Terms

`describe` must state what the source's own terms say and where. Luminary shows it before the
connector is installed and stores it in every bundle. This SDK's licence covers its code, not
any source's terms.
