# Desktop bundle

How Luminary is packaged as an app a user installs and opens — no terminal, no
Homebrew, no separate Ollama install, no `.env`: a signed `.app` on macOS, a
setup `.exe` on Windows, an AppImage or `.deb` on Linux.

Read this before changing `scripts/desktop/` or `scripts/macos/`.

## Layout

`build/stage` is assembled to become `Contents/Resources` verbatim:

```
stage/                        <- Contents/Resources
├── surface-manifest.json     boot-fatal if missing
├── frontend/dist/            public-mode SPA
├── backend/{app,alembic,alembic.ini,pyproject.toml}
├── python/                   relocatable CPython + all dependencies
├── ollama/{ollama,llama-server}
└── licenses/                 THIRD-PARTY-LICENSES.txt, Ollama, llama.cpp, Luminary
```

The tree mirrors the repo because `backend/app` resolves `surface-manifest.json`,
`frontend/dist`, `alembic.ini` and `pyproject.toml` through
`Path(__file__).resolve().parents[2]` — which, from `stage/backend/app/config.py`,
is `stage`. Same contract the release tarball already relies on
(`.github/workflows/release.yml`).

Everything writable lives in the app's local data directory:
`luminary.db`, `vectors/`, `models/`, `ollama/models/`, `.env`, and `graph.kuzu` in
libraries from before 0.15.0 (read once by the graph import, never written).
That is `~/Library/Application Support/sh.luminary.app/` on macOS,
`%LOCALAPPDATA%\sh.luminary.app\` on Windows and `~/.local/share/sh.luminary.app/`
on Linux. **Local, never roaming**: `stage::data_dir` uses `app_local_data_dir`,
because Windows' `%APPDATA%` is copied to a domain server at every sign-in. The
two are the same directory on macOS and Linux.

Nothing is ever written inside the install — the macOS bundle is code-signed and
a write would break the signature, and the Windows and Linux install directories
are not the app's to write.

## Shell

`src-tauri/` is a Tauri v2 crate. It opens a window on a bundled boot page,
starts both children, waits for the backend to accept connections, then
navigates the window to the backend's own origin.

Serving the SPA from the backend keeps it same-origin with the API, so neither
CORS nor the `Host` check (`HostGuard`) needs relaxing — a webview on
`tauri://localhost` calling `127.0.0.1` would be blocked by both.

- **Ports are allocated at launch** (`bind` to `:0`, read, release). Fixed ports
  collide with a user's own Ollama on 11434 or an older Luminary on 7820. The
  backend reuses last launch's port (`backend.port` in the data dir) while it is
  free, because `tailscale serve` forwards a phone to a fixed port (#535).
- **Both children start from `env_clear()`**, so a user's `DYLD_*`, `PYTHON*` or
  `VIRTUAL_ENV` cannot reach them. `PATH` is rebuilt to include
  `<stage>/python/bin`, where the staged interpreter's console scripts live. Proxy variables are added back
  (`luminary_host::proxy_env`): the shell's own `*_PROXY`, else the Windows system proxy,
  with loopback in `NO_PROXY`. Ollama is Go and reads nothing else, so without them a model
  pull fails on a proxied network (#155).
- **Both pipes are drained.** An undrained pipe fills its 64KB buffer and blocks
  the child on its next write; uvicorn logs to stderr, so piping stderr without
  a reader wedges the backend seconds into startup.
- **The backend's working directory is `DATA_DIR`**, which turns the
  CWD-relative `.env` lookup into a user-editable file in a findable place.
- **Single instance is enforced** by `tauri-plugin-single-instance`. A second
  backend on the same library would contend for its port and SQLite's write lock.
  `RunEvent::Reopen` handles the macOS case that plugin does not cover —
  Spotlight or the Dock reactivating an app that is already running — by
  unminimizing and focusing the existing window.
- **Children are killed on exit** for the same reason: a survivor holds that
  lock against the next launch.

### Nothing survives the shell

A crash or force-quit never delivers `RunEvent::Exit`, so "killed on exit" alone
is not enough. Four mechanisms overlap, because no single one covers every way a
process can end:

1. Both children are tracked as a tree, which also catches Ollama's model
   runners — its own children, which used to survive a kill of their parent. On
   unix that is `process_group(0)` plus `killpg`. Windows has no process group a
   GUI binary can reach, so each child gets a Job Object with
   `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`: the kernel kills its members when the
   last handle closes, which is the only mechanism there that survives a parent
   with no chance to run code. Both live in `src-tauri/host` and are exercised
   by `host/tests/tree.rs` on whichever platform runs it.
2. Shutdown asks, waits, then kills. The backend is asked over HTTP
   (`POST /setup/shutdown`, per-launch secret) and what accepts is **not** also
   signalled — a second SIGTERM while uvicorn is unwinding sets `force_exit` and
   abandons the drain. What refuses gets SIGTERM, a grace period, then SIGKILL;
   SIGKILL alone leaves SQLite's WAL unmerged. **Windows has no polite signal**,
   so the HTTP ask is the only graceful path there and anything that declines it
   is terminated.
3. The backend watches `LUMINARY_PARENT_PID` (`backend/app/parent_watch.py`) and
   stops itself if the shell disappears. This is the only mechanism that works
   when the shell had no chance to run code at all.
4. Whatever still slips through is reaped on the next launch from `.runtime.json`
   in the library directory — **matched by executable path, not pid alone**, so a
   recycled pid can never cause an unrelated process to be killed, including the
   user's own `ollama serve`.

### Startup failures are visible

`boot()` reports each step to the splash. Two properties make that trustworthy:

- The last event is retained and exposed as a `boot_state` command. `emit`
  reaches whoever is listening at the time, and `boot` can fail in microseconds —
  before the splash has parsed its own script. Pulling closes that race.
- `withGlobalTauri` must stay enabled. The splash has no bundler and reaches IPC
  through `window.__TAURI__`; without it the page throws on its first line and
  freezes on "Starting up" forever.

Waiting for the backend watches for the port, **for the child exiting**, and for
the deadline. uvicorn runs lifespan startup before binding a socket, so a failed
migration or a bad `DATA_DIR` means the port never opens — which as a pure TCP
poll looked identical to a slow start for three minutes and then reported
nothing useful.

Everything goes to a log outside `DATA_DIR` (rotated, 3 kept), deliberately so:
an unwritable library is itself a failure worth logging. macOS
`~/Library/Logs/Luminary/luminary.log`, Windows
`%LOCALAPPDATA%\Luminary\Logs`, Linux `$XDG_STATE_HOME/luminary` falling back
to `~/.local/state/luminary`. The failure screen offers a redacted diagnostic report and a
pre-filled GitHub issue, opened from Rust so no window is granted the ability to
open arbitrary URLs. Redaction is tested in `src-tauri/src/report.rs`.

The staged payload is found via `LUMINARY_STAGE`, then `resource_dir()`, then
`build/stage`, so the shell is runnable before there is anything to sign. Before
spawning anything the shell checks the pieces it needs are actually present; a
partial payload otherwise fails much later as a path-shaped error that reads like
a bug rather than a damaged install.

`make desktop-dev` runs it against `build/stage`; `make desktop-app` produces an
unsigned `Luminary.app` and refuses to run against an incomplete stage.
`make desktop-test` runs the workspace's tests and clippy, plus clippy for
`x86_64-pc-windows-msvc` on `luminary-host` alone. That last one is the only
Windows compile available locally: `tauri-build` needs a resource compiler macOS
does not have, which is why every platform-specific piece lives in that crate
rather than behind `#[cfg(windows)]` inside the shell. CI runs the whole
workspace on `macos-15` and `windows-latest` — ordinary `make ci` is ubuntu-only
and cannot build this crate at all.

The app icon in `src-tauri/icons/` is a placeholder generated from the web
logo and needs replacing with real artwork before release.

The SPA is served from `http://127.0.0.1:<port>`, which Tauri treats as a
remote URL, so `window.__TAURI__` is **not** injected into it. Only the boot
page can use IPC. Any desktop-only affordance in the SPA — revealing the
library in Finder, for instance — needs a capability granting IPC to that
origin first.

## Release

`make stage` → `make desktop-app` → sign → verify → DMG → notarize → publish,
driven by `.github/workflows/release-macos-app.yml` on a `macos-15` runner.
`make desktop-adhoc` runs the same chain locally with the ad-hoc identity, which
exercises everything except notarization.

Signing is **inside-out**: every nested Mach-O first, then the interpreter and
the inference binaries with pinned identifiers, then the bundle itself. Binaries
are enumerated by content (`file --mime-type`), not by extension — `python3.13`,
`ollama` and `llama-server` have none. Tauri's own signer is unused because it
runs `codesign --deep`, which would apply one entitlement set to everything.

Two entitlement sets:

| Binary | Entitlements | Why |
|---|---|---|
| Outer app | `allow-jit` | WebKit runs JS out of process so it is not strictly needed; granted because any in-process `wry` evaluation path would need it. **No** `disable-library-validation` — this process loads only system frameworks and stays hard. |
| Interpreter and everything under it | `disable-library-validation`, `allow-jit` | We re-sign all ~350 nested binaries, so validation would nominally pass — but one miss turns an unsigned `.so` from a failed import into an app that will not launch, and `pip` installs user-chosen packages into `DATA_DIR/extras` that nobody has signed. `allow-jit` covers `libffi`'s `MAP_JIT` pages for `ctypes` callbacks, reachable via kuzu, pymupdf and keyring, whose failure mode is a SIGKILL with no traceback. |

Omitted deliberately: `allow-unsigned-executable-memory` (strictly weaker than
`allow-jit`) and `allow-dyld-environment-variables` (both children are spawned
with a cleared environment).

Entitlement plists must contain **no XML comments** — AMFI's parser rejects them
with a syntax error at sign time.

`--identifier sh.luminary.app.python` is **frozen**. Keychain ACLs bind to the
designated requirement, which embeds it; `settings_service` stores API keys
through `keyring`, so rotating the identifier makes every user's stored keys
unreachable.

One notarization round covers both artifacts: the ticket includes every nested
cdhash, so the DMG is submitted and then both DMG and `.app` are stapled — the
app so it still validates offline once dragged out. `notarytool submit --wait`
does not reliably exit non-zero on rejection, so `notarize.sh` asserts
`status == "Accepted"` and prints the log's issues.

**There is no auto-updater.** Distribution is a downloaded DMG. The plugin is
not a dependency and no signing key is configured, so publishing update
artifacts would ship something nothing can consume. Wiring it later means adding
`tauri-plugin-updater`, generating a keypair with `tauri signer generate`, and
putting the public key in `tauri.conf.json`. Two things to decide first: macOS
has no binary diffing, so every update is the full ~700 MB; and the updater
writes over the installed `.app`, which fails silently for a non-admin user.
Models live in `DATA_DIR` and are never re-downloaded by an update.

### Credentials

| Secret | Contents |
|---|---|
| `APPLE_CERTIFICATE` | base64 of the Developer ID Application `.p12` |
| `APPLE_CERTIFICATE_PASSWORD` | its export password |
| `APPLE_SIGNING_IDENTITY` | `Developer ID Application: <name> (<team>)` |
| `KEYCHAIN_PASSWORD` | any value; for the ephemeral CI keychain |
| `APPLE_API_KEY` | base64 of the App Store Connect `AuthKey_*.p8` |
| `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `APPLE_TEAM_ID` | from App Store Connect |

**There is no Tauri updater.** `tauri.conf.json` declares no updater plugin and the release
workflow sets no `TAURI_SIGNING_PRIVATE_KEY`, so there is no update keypair to generate or lose.
A new version is installed by downloading the new DMG; `luminary update` covers the script
install instead. Do not add updater secrets to CI without adding the plugin that reads them.

### Sizes

678 MB DMG (ULFO/LZFSE), measured on the v0.8.28 release artifact (678,401,570 bytes).

## Windows and Linux installers

The stage is the same tree. The installer puts it in the resource directory
beside the executable, which `stage_dir` finds through `resource_dir()` as on
macOS. Targets and `bundle.resources` come from `tauri.windows.conf.json` and
`tauri.linux.conf.json`, which Tauri merges over `tauri.conf.json` on that
platform only.

| | Windows | Linux |
|---|---|---|
| Format | NSIS `-setup.exe`, per-user, no admin prompt | AppImage and `.deb` |
| Interpreter | PBS `windows-x86_64-none`: `python/python.exe`, `Lib/site-packages` | PBS `linux-x86_64-gnu`, laid out as on macOS |
| Engine | `ollama/ollama.exe` beside `ollama/lib/ollama/` | `ollama/ollama` beside `ollama/lib/ollama/` |
| Signing | None; SmartScreen warns until a certificate exists | None |
| Built by | `desktop-installers.yml` only — the shell cannot be compiled for Windows on a Mac | `desktop-installers.yml`, or `make stage desktop-installer` on Linux |

**Linux builds on Ubuntu 22.04.** An AppImage runs only on a glibc at least as
new as the one it was built against, and 22.04 is the oldest base with
WebKitGTK 4.1.

**The AppImage never ships a library the host's graphics drivers link against.** AppRun puts
`usr/lib` ahead of the system on the library path, while Mesa, EGL and the Vulkan drivers always
come from the host. 0.13.8 bundled Ubuntu 22.04's libwayland 1.20; Mesa 26 needs
`wl_display_create_queue_with_name` and two more symbols from 1.23+, so `libEGL_mesa` failed to
load, WebKit's web process aborted with `EGL_BAD_PARAMETER`, and the window stayed blank on
Fedora 44 and Bluefin. tauri's pinned linuxdeploy ignores `LINUXDEPLOY_EXCLUDED_LIBRARIES`, so
[`prune_appimage.sh`](../scripts/desktop/prune_appimage.sh) removes `libwayland-*` and the driver
libraries after the build and repacks the image.
[`check_appimage_host_libs.sh`](../scripts/desktop/check_appimage_host_libs.sh) is the gate: it
resolves every Mesa driver with the bundle first, in Fedora, Arch, Ubuntu 24.04 and Debian
containers, and CI runs it once against the unpruned image, where it must fail. A library it
reports goes into the prune list.

**The engine ships CPU, Vulkan and CUDA 13 runners — not CUDA 12.** Ollama's
archive for these platforms is ~1.4 GB because it carries both CUDA generations;
CUDA 12 alone is 1152 MB of the Windows zip. A GPU that CUDA 13 cannot serve —
an older card, or a driver below its floor — runs through Vulkan, which Ollama
enables by default and vendor drivers ship on Windows. AMD is Vulkan-only: ROCm
is a separate archive. `stage_ollama.sh` checks the archive against the release's
`sha256sum.txt` and fails the build if either kept runner is missing, so the
bundle cannot quietly stop matching the hosts `host_support` offers a local model.

**Windows console-script launchers are deleted, not rewritten.** uv's
`Scripts/*.exe` carry the build machine's interpreter path inside the binary, so
none survives installation, and the extensionless `scripts=` files some packages
ship (jsonpatch, jsonpointer) name it in a shebang Windows cannot run. The whole
directory is emptied; it stays because the shell still puts it on `PATH`. The
backend runs pip as `python -m pip`; a dead launcher left on the backend's `PATH`
would be found by `shutil.which` and then fail.

**CI launches what it built.** `desktop-installers.yml` installs each package on
a clean runner and runs `verify_installed.sh`, which waits for the shell's
`ready` line, then for `page loaded: <backend>/` -- `ready` is only the backend, and 0.13.8
passed it with a dead web process. It fails on the shell's failure line or on the engine not
starting. The Linux job opens the `.deb` first and the AppImage second, against the library
the first launch created, then the AppImage again on Fedora under a headless Wayland session
([`wayland_session.sh`](../scripts/desktop/wayland_session.sh)): xvfb is X-only and runs the Mesa
the image was built against, so it cannot show this class of failure. On Linux the shell copies its
stderr, and WebKit's, into `luminary.log` as `[webview]` lines. The runners have no GPU: this proves the install, the
layout and the CPU path, never which accelerator a real machine gets.

**Remove through the same one-liner, not the OS alone.** `LUMINARY_UNINSTALL=1` with
`get-luminary.ps1` / `.sh` deletes only what Luminary wrote:

- the app, through the NSIS uninstaller or `apt-get remove` (refused if apt would take any
  other package with it), or the AppImage's own named files;
- the engine copy in `<library>/engine`, which the app rebuilds;
- `luminary.log` and its rotations;
- a launcher or menu entry only if its contents are the ones the script wrote;
- then any folder those removals left empty.

It never deletes the library, the models, or a file it does not recognise. It prints each
of those folders with the exact command to delete it. Processes are matched by exact
executable path, never by name, so a user's own `ollama serve` survives. A Windows
install folder not named `Luminary` may be shared with other software; only Luminary's
exact files are touched there, and the folder is never offered for deletion. The NSIS
uninstaller alone is not enough: it leaves `%LOCALAPPDATA%\Luminary` (the logs live
there), and its "Delete app data" checkbox removes the whole library in one click.

CI uninstalls through both scripts with a planted foreign file. It fails if that file,
or the library, is gone.

**A user's own Ollama is reported and never changed.** Luminary's engine runs on a
private port with its own `OLLAMA_MODELS`, so the two share only GPU memory; the script
warns when the user's is running. It offers to reuse the user's copies of the models
`model_registry.REGISTRY` knows (`LUMINARY_REUSE_MODELS=1` without asking, `0` never).
Each blob is checked against its digest before the manifest is copied, and a failure
removes only what that run added.

| | Linux | Windows |
|---|---|---|
| Method | Hard link | Copy |
| Why | Costs no space, and deleting a link leaves the user's file | A hard link would stop the user's Ollama deleting a model while Luminary has it open |

**The scripts refuse to install an older version over a newer one** (override:
`LUMINARY_ALLOW_DOWNGRADE=1`). The older app does not have the newer migrations, so it
may not open the library the newer one upgraded.

**Every DLL the Windows install imports must ship with it or come with Windows**
(`verify_dll_imports.ps1` in CI). The runners have the Visual C++ runtime installed, so a
launch there cannot show that a clean machine lacks it.

**A failed run writes `luminary-<install|uninstall>-report.txt`** to the Desktop (else
home) with the home path, user and computer names removed. Only on a yes does it open a
`mailto:` to the maintainer with the report filled in; the script never sends anything
itself, because a public script cannot hold a mail credential. A refusal the user can act
on (unsupported host, too little disk, Luminary still open) writes no report.

## Scripts

`scripts/desktop/` is shared by every platform and decides what ships;
`scripts/macos/` adds what only a signed Mac bundle needs.

| Script | Does |
|---|---|
| `desktop/lib.sh` | Pins, paths, and the shared steps: dependency profile, test-suite and dependency prunes, `.pth`, shebangs, byte-compiling. Sourced by every script. |
| `desktop/verify_imports.py` | The required and forbidden import lists, run by every platform's stage verifier. |
| `desktop/stage_payload.sh` | Backend source, SPA, manifest, license notices. Strips `code_executor`. |
| `desktop/stage_python.sh` | Windows and Linux: relocatable interpreter + every dependency. |
| `desktop/stage_ollama.sh` | Windows and Linux: checksummed engine, CPU + Vulkan + CUDA 13. |
| `desktop/stage_notices.sh` | Every platform, last: `THIRD-PARTY-LICENSES.txt` from `third_party_notices.py`. |
| `desktop/verify_stage.sh` | Windows and Linux: relocatability + import + real boot of the staged backend. |
| `desktop/verify_ollama.sh` | Windows and Linux: structure + a real pull and generation. |
| `desktop/verify_installed.sh` | Launches an installed app and waits for the shell's `ready` line. |
| `desktop/verify_dll_imports.ps1` | Windows: every DLL the install imports ships with it or is part of Windows. |
| `macos/stage_python.sh` | macOS runtime: the shared steps plus arm64 thinning and hardlink breaking. |
| `macos/stage_ollama.sh` | Bundled inference server, thinned to arm64. |
| `macos/verify_stage.sh` | Relocatability, Mach-O linkage, import + real boot of the staged backend. |
| `macos/verify_ollama.sh` | Structure + a real pull and generation. |
| `macos/sign.sh` | Inside-out signing. `--adhoc` for a run without a certificate. |
| `macos/verify_signed.sh` | Signature, arch, attribution and seal-intact gates. |
| `macos/dmg.sh` | Compressed disk image via `hdiutil`. |
| `macos/notarize.sh` | Notarize and staple one artifact. Run on the `.app` before `dmg.sh`, then on the DMG. |
| `macos/uninstall.sh` | Removes the app, logs and caches. Asks separately before the library, and keeps it by default. |

`make stage` runs all three staging steps for the host platform; `make
verify-stage` runs both of its verifiers. No `make` exists on the Windows runner,
so the workflow calls the scripts there directly.

`uninstall.sh` is for the DMG install only. A `bootstrap.sh` install is removed
with `luminary uninstall`, which also unregisters the login agent — and its
library is a different tree (`~/.luminary`, not Application Support). A user who
has run both has two independent libraries and two Ollama model stores; nothing
detects or reconciles that today.

## Python runtime

Dependencies are installed into a `python-build-standalone` distribution's own
`site-packages`, not a venv. A venv records an absolute `home =` in
`pyvenv.cfg`, and `uv venv --relocatable` only rewrites console-script shebangs.
CPython derives `sys.prefix` by walking up from the resolved executable to the
`lib/python3.13/os.py` landmark, and the PBS binary links
`@executable_path/../lib/libpython3.13.dylib`, so a directory copy relocates
with no absolute paths.

Constraints that fall out of that, each enforced in `stage_python.sh`:

- PBS ships an `EXTERNALLY-MANAGED` marker; `uv pip sync` refuses to install
  until it is removed.
- The backend reaches `sys.path` through the relative `.pth` line
  `../../../../backend`. The app launches with `python -I`, which drops
  `PYTHONPATH` and `PYTHONHOME` so a user's own Python cannot leak in — leaving
  the `.pth` as the only route.
- Byte-compiled with `--invalidation-mode unchecked-hash`. `ditto`, DMG creation
  and notarization rewrite mtimes, which would invalidate timestamp-based `.pyc`
  and send a read-only bundle trying to rewrite them.
- uv's hardlinks back into `~/.cache/uv` are broken after install. Otherwise
  `codesign --force` mutates the shared cache inode instead of the bundle's copy.
- litellm's tiktoken files are restored to the bytes tiktoken pins
  (`repair_tiktoken_cache.py`, I-72). litellm's `win_amd64` wheel ships them with CRLF line
  endings, and a mismatched file makes `import litellm` download it again.
- Console-script shebangs are rewritten to the sh/Python trampoline below, since
  uv writes them pointing at the build machine's interpreter. The sidecar's `PATH`
  includes `<Resources>/python/bin`, so a script found there must run from it.

  ```sh
  #!/bin/sh
  ''''exec "$(dirname "$0")/python3.13" "$0" "$@" # '''
  ```

- `_sysconfigdata__*.py` records the build machine's path and is rewritten to a
  synthetic prefix.

### Prunes that look safe and are not

Prunes are guarded by the import smoke test, not by reasoning:

- **`litellm/proxy`** (27 MB). `litellm_core_utils.litellm_logging` imports
  `integrations.gcs_bucket` at module scope, which imports `litellm.proxy._types`
  — plain `import litellm` needs it.
- **`libarrow_substrait`** (and `_dataset`, `_acero`). `pyarrow/lib.*.so` links
  all three directly; removing substrait breaks `import pyarrow` and cascades
  into `lancedb`, `sentence_transformers` and `gliner`. Only `libarrow_flight`
  is unreferenced.
- **`pip`** is kept deliberately — post-install components need it.

### `LC_ID_DYLIB` is not a dependency

`otool -L` lists a library's own install name first, and that name records where
it was built: PBS's prefix for `libpython3.13.dylib`, a `/Users/runner/...` tree
for `pymupdf/_extra.so`, `/opt/homebrew/opt/libomp` for torch's `libomp.dylib`.
Consumers resolve through `@rpath`, so those are identity, not linkage. A check
for external linkage must exclude the install name (`otool -D`) or it reports
three false positives. Excluded, the stage has zero external linkage.

## Licence notices

`stage_notices.sh` writes `licenses/THIRD-PARTY-LICENSES.txt` with the staged interpreter, after
the payload and the runtime: a contents list, then each licence text once, then "same text as"
for repeats. Its header states the build's licence, worked out from the packages present
(`releasing.md`, "The licence of a release").

| Covered | Text taken from |
|---|---|
| Every `*.dist-info` in the staged `site-packages` | The dist-info's licence files, then licence files at the top of the package's own directory |
| CPython | The runtime's `LICENSE.txt` |
| Libraries python-build-standalone links into CPython (OpenSSL, SQLite, libffi, ...) | `third_party/python-build-standalone/`, per platform in `pbs.json`; a library whose modules staging pruned is left out |
| Every non-dev package in `frontend/package-lock.json` | Licence files anywhere in the package, outside nested `node_modules` |
| Crates compiled into the shell: normal dependencies of `src-tauri` for the host triple, plus Rust's standard library | Licence files at the top of the crate, from `cargo metadata` |
| Go modules compiled into `ollama`, read from the build info in the staged binary, plus Go's standard library | `third_party/go/`, keyed by module path |
| Libraries llama.cpp vendors into `llama-server` (cpp-httplib, nlohmann/json, stb, miniaudio, subprocess.h) | `third_party/llama.cpp/`, at the tag Ollama pins |
| A package that ships no text | `scripts/desktop/third_party/`, keyed by name or glob in `vendored.json`; each file's first line is its upstream URL |

A package with no text from any of these **fails staging, naming it**. Add the upstream licence
file to `third_party/` and key it; never key a package to a text other than its own. An npm entry
restricted by `os` or `cpu` is skipped: it is a native binary run under node, never part of the
browser bundle. Step 10 of both `verify_stage.sh` scripts reruns the generator with `--check` and
fails when the file is missing or no longer matches the stage. `test_third_party_notices.py`
guards each of these failures.

Two pins fail staging until their texts are re-vendored:

| Pin | Fails when | Re-vendor |
|---|---|---|
| Runtime build | `python/BUILD` or the interpreter version differs from `pbs.json`. A uv upgrade can change the build behind the same `PY_RELEASE`. | `uv run --no-project python scripts/desktop/vendor_pbs_licences.py <build> <version>`. The install_only build uv stages carries no library licences, so it reads the full archives. |
| llama.cpp tag | Ollama's `LLAMA_CPP_VERSION` at `OLLAMA_VERSION` differs from `third_party/llama.cpp/components.json` (`stage_payload.sh`) | Fetch each library's licence at the new tag; `LLAMA.CPP-LICENSE` itself is fetched at that tag |

Not in this file, and why:

- CUDA is not in the installer. The app downloads it later from Ollama's own release archive.
- The Linux AppImage bundles system libraries (GTK, WebKitGTK and others), and linuxdeploy copies
  each one's Debian `copyright` file beside it.
- The Windows runtime's `vcruntime140.dll` and `vcruntime140_1.dll` are Microsoft's Visual C++
  redistributable, shipped as python-build-standalone ships them.
- On Linux, `_dbm` links Berkeley DB under the Sleepycat licence. That licence asks for an offer of
  the source of the software that uses it, and the AGPL source offer already makes one.

## Ollama

Ollama is bundled rather than raw `llama-server`, so the LiteLLM `ollama/`
provider, model registry, pull progress, `keep_alive` and vision handling work
unchanged. It runs on a private port with its own `OLLAMA_MODELS`, leaving a
user's existing Ollama.app untouched and off 11434.

Source is the official `ollama-darwin.tgz`. A Homebrew tree cannot be bundled —
it symlinks `mlx_metal_v3/libmlxc.dylib` into `/opt/homebrew`.

Staging drops 404 MB to 43 MB (`ollama` + `llama-server`):

| Removed | Size | Reason |
|---|---|---|
| 22 `libggml*`/`libllama*`/`libmtmd*` dylibs | 32 MB | x86_64-only, the Intel runner's. `llama-server` is arm64 and statically embeds ggml and Metal. |
| `mlx_metal_v3/`, `mlx_metal_v4/` | 323 MB | MLX serves MLX-format models only; GGUF runs through `llama-server`. **The shipped model set is GGUF-only as a result** — adding an MLX model means restoring these. |
| Intel slice of `ollama` | 37 MB | Universal binary, thinned to arm64. |

The archive is flat: `ollama`, `llama-server` and the runner libs sit side by
side, so `OLLAMA_LIBRARY_PATH` points at that directory. The `lib/ollama/`
nesting is Homebrew-specific.

Model pulls use `POST /api/pull` over HTTP, so nothing needs an `ollama` binary
on `PATH` — which is what makes provisioning work from a GUI-launched process.

## Startup cost

Measured on the packaged app, Apple Silicon:

| | Backend answering | App usable |
|---|---|---|
| First ever launch | ~21 s | ~28 s |
| Every launch after | ~3.8 s | immediately after |
| First launch, no network | — | fails in ~5 s with a retry |

Two things keep it there, and both are easy to undo by accident.

**Nothing heavy is imported at module scope.** `langchain_text_splitters`
imports sentence-transformers, and therefore torch, when it loads — 5.4 s of
every cold start for something not needed until a document is chunked. It is
imported inside `_splitter_cls()` in `chunk.py`, `tech_book_chunker.py` and
`paper_chunker.py` instead. Removing that alone took cold start from 9.0 s to
3.1 s. `litellm` still costs 1.6 s at import; its exception classes are
module-level constants referenced in 64 places, so deferring it is a larger
change than the saving justifies.

Check before adding a dependency to an import path that runs at boot:

```
python -X importtime -c "import app.main" 2>&1 | sort -t'|' -k2 -rn | head
```

**Only required phases block the user.** `startup_status` marks `db` and
`embedder` required; the entity model (1.1 GB), reranker and chat model are
not. `SetupGate` gates on `blocking`, so optional downloads continue behind a
pill in a working app. Marking a new phase required means every user waits for
it on first run, which is why a test pins that set.

## Model provisioning

**Setup fetches the embedder alone.** The entity model and the reranker are
`ModelSpec.on_request`: their phases read `missing` until the user installs them
(`hf_model` components), and their loaders already fail soft without them. What
Luminary suggests for a host is `components._advice`: it recommends, the user
decides, and a local model is not offered at all on a host
`local_inference_support` refuses, whose chat and vision phases read
`unavailable` rather than failed.

`warmup.py` runs one task per model: fetch if absent, then construct. Downloads
overlap; construction still serialises on the single-worker executor and
`MODEL_LOAD_LOCK`, whose invariant — `from_pretrained` mutates process-global
torch state — is unchanged.

The split exists because `from_pretrained` downloads *and* builds in one call,
so the load lock was also serialising ~1.4 GB of network-bound work. Two
constraints fell out of doing it properly:

- **Per model, not batched.** Fetching everything before constructing anything
  made the 128 MB embedder wait on the 1.1 GB entity model, pushing time-to-
  usable from 45 s to 62 s. Per-model tasks bring it to 28 s.
- **`ignore_patterns` is mandatory.** `snapshot_download` takes a whole repo
  where `from_pretrained` takes what it needs. The cross-encoder repo publishes
  1.2 GB of ONNX, OpenVINO and Flax variants beside a 127 MB torch checkpoint,
  so unfiltered pre-fetching downloaded 2.7 GB instead of 1.4 GB. The filter
  cuts the other way too: GLiNER ships only `pytorch_model.bin`, so excluding
  torch checkpoints there would leave nothing to load.

Concurrent `snapshot_download` also races on tqdm's class-level lock
(`type object 'tqdm' has no attribute '_lock'`), so hub progress bars are
disabled — progress is reported from cache directory size instead.

**Offline first run** is caught by a reachability probe before any download, so
it fails in ~5 s with "No internet connection" rather than letting each loader
rediscover it over ~75 s. Models that could not be fetched are not then handed
to a constructor that would fail more slowly and overwrite the message.
`POST /setup/retry` re-runs only the failed phases.

## Working on the staged tree

`.pyc` files are compiled with `unchecked-hash`, so Python **never checks
whether the source changed**. Copying edited files into `build/stage` does
nothing — the stale bytecode still runs. Re-run `make stage-payload`, which
clears `__pycache__` first. This is silent and costs a confusing measurement
every time it is forgotten.

Optional pieces are installed after the app, from the catalogue in
`app/services/components.py`, via `GET|POST|DELETE /setup/components`. That
catalogue is the single source of truth for model names.

Two things must stay out of the installer:

| Component | Kind | Why not bundled | Installs to |
|---|---|---|---|
| `transcription` (faster-whisper) | `python_extra` | Pulls PyAV, whose wheels bundle `libx264`/`libx265` (GPL-2.0-or-later). `libavcodec`/`libavformat`/`libavfilter`/`libavdevice` hard-link them via `@loader_path`, so they cannot be stripped from the wheel. | `DATA_DIR/extras` |
| `ffmpeg` | `tool` | Static builds carrying x264/x265 are GPL. | `DATA_DIR/bin` |

GPL code stays out of a distributed installer. Builds are AGPL-3.0 only through PyMuPDF and
ebooklib, which #377 may replace, and bundled GPL codecs would keep them copyleft after that.
`faster-whisper` therefore sits in its own `media` dependency group,
which the bundle does not install; `AudioTranscriber.__init__` raises through
`require_extra(..., group="media")` until the component is present.

`licence` is a field on every catalogue entry and is shown before a download
starts. `test_setup_and_paths.py` asserts that copyleft entries are marked as
not distributed, and that `faster-whisper` stays out of `full`.

**Resolution.** `resolve_tool()` searches `DATA_DIR/bin` before `PATH`;
`activate_extras()` adds `DATA_DIR/extras` to `sys.path` during startup, before
anything imports from it. A GUI-launched process gets a minimal environment and
cannot rely on a user's shell.

**What the UI may offer.** `GET /setup/capabilities` reports what this install
can actually ingest, so the frontend does not encode which component enables
which feature — video needs both a transcriber and ffmpeg. A link a connector
claims checks its own components before the fetch. `UploadDialog` hides the Web URL tab, the
audio/video content types and the media file extensions accordingly, and
`VoiceRecordButton` hides itself on `dictation`. Two mode axes apply:
`surface-manifest.json` decides what is built, capabilities decide what is
offered at runtime.

`dictation` is `transcription` alone — the browser hands the backend Opus in a
WebM container and PyAV decodes it, so no ffmpeg. It is a separate key rather
than a reading of `audio_ingest` so that the mic button never has to know which
component happens to back it.

**Installation.** `python_extra` components use the bundled `pip` with
`--target`, never the bundle's own `site-packages` — that tree is read-only and
code-signed. This is why `pip` is not pruned from the staged runtime. There is
no automatic uninstall for them: `pip --target` cannot remove, and deleting the
extras directory would take unrelated components with it.

## The microphone

Two things gate it, and **both are invisible in development**: `tauri dev` runs
a bare binary, which inherits the terminal's TCC grant and enforces no
entitlement. A signed bundle does neither.

- `NSMicrophoneUsageDescription` in `src-tauri/Info.plist`, which Tauri merges
  into the bundle's own. Without it macOS does not deny the microphone — TCC
  **terminates the process** the moment `getUserMedia` reaches for it.
- `com.apple.security.device.audio-input` in `src-tauri/entitlements.plist`.
  The hardened runtime denies the device without it.

`verify_signed.sh` checks for both on the built artefact, before a notarization
round trip is spent.

Neither entitlements file may carry an XML comment. AMFI's parser is stricter
than `plutil`'s: the file lints clean and `codesign` then fails with
`AMFIUnserializeXML: syntax error`.

## Constraints

- **Apple Silicon, macOS 14+.** `lancedb` publishes no macOS x86_64 wheel and
  `onnxruntime` cp313 ships only `macosx_14_0_arm64`.
- **Windows and Linux are x86_64 only.** No arm64 installer is built for either.
- **Model weights are not bundled.** ~3.5 GB of encoder and LLM weights are
  fetched on first run behind a progress UI.
- **`torch` ships in v1.** `optimum`, `sentence-transformers` and `gliner` each
  declare `torch` unconditionally, so moving the encoders to ONNX via `optimum`
  *increases* size. Dropping torch means replacing all three, and yields nothing
  until GLiNER is the last one done. Tracked separately, eval-gated.
