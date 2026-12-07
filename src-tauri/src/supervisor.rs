//! Spawns, supervises and reaps the backend and the local model server.

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use luminary_host::{alive, executable_of, Tree};
use serde::{Deserialize, Serialize};

use crate::logging;
use crate::stage::{OLLAMA_BINARY, OLLAMA_LIBRARY_DIR, PYTHON_BINARY};

/// Enough of a child's output to explain why it died, without turning the
/// failure screen into a wall of text.
const TAIL_LINES: usize = 60;

/// How long a child gets to exit on SIGTERM before SIGKILL. The backend's own
/// shutdown path is bounded at 5s, so this only has to cover that plus slack.
const TERM_GRACE: Duration = Duration::from_secs(6);

/// Processes we spawned last time, so a crash cannot strand them.
const RUNTIME_FILE: &str = ".runtime.json";

/// Bound on the whole stop request. It runs on the quit path, so a backend that
/// is wedged rather than listening may not add seconds to closing the window.
const ASK_TIMEOUT: Duration = Duration::from_secs(2);

/// Where the staged interpreter keeps its console scripts.
#[cfg(windows)]
const SCRIPTS_DIR: &str = "python/Scripts";
#[cfg(not(windows))]
const SCRIPTS_DIR: &str = "python/bin";

/// The system minimum a child needs on `PATH`, beyond the staged tree.
#[cfg(windows)]
const SYSTEM_PATH: &[&str] = &[r"C:\Windows\System32", r"C:\Windows"];
#[cfg(not(windows))]
const SYSTEM_PATH: &[&str] = &["/usr/bin", "/bin"];

#[cfg(windows)]
const PATH_SEPARATOR: &str = ";";
#[cfg(not(windows))]
const PATH_SEPARATOR: &str = ":";

/// Environment a child needs from ours, and nothing else (see `base_env`).
///
/// Windows CPython does not start without `SystemRoot`: it is how every DLL
/// search and the temp directory are resolved. `USERPROFILE` is what `Path.home()`
/// reads there. `USERNAME`: torch calls `getpass.getuser()` on import, which has
/// no fallback on Windows.
#[cfg(windows)]
const INHERITED_ENV: &[&str] = &["SystemRoot", "USERPROFILE", "USERNAME", "TEMP", "TMP"];
#[cfg(not(windows))]
const INHERITED_ENV: &[&str] = &["HOME"];

/// How to ask a child to stop before signalling it.
///
/// Only the backend has one: it serves HTTP on a port we chose and we hand it
/// the secret at spawn. Ollama has no equivalent and takes the signal.
struct StopRequest {
    port: u16,
    token: String,
}

struct Tracked {
    name: &'static str,
    child: Child,
    /// The child and everything it spawns. Dropping it on Windows closes the
    /// job object, which kills the tree -- so this outlives `shutdown`.
    tree: Tree,
    exe: PathBuf,
    tail: Arc<Mutex<VecDeque<String>>>,
    stop: Option<StopRequest>,
}

/// What survives this process, so a crash cannot strand a tree.
///
/// `pgid` is the unix process group. Windows writes the child's own pid there:
/// a job object dies with the process that made it, so there is nothing
/// group-shaped to record and recovery walks the parent chain instead.
#[derive(Serialize, Deserialize)]
struct Record {
    name: String,
    pid: i32,
    pgid: i32,
    exe: String,
}

#[derive(Default)]
pub struct Supervisor {
    children: Mutex<Vec<Tracked>>,
    runtime_file: Mutex<Option<PathBuf>>,
}

impl Supervisor {
    pub fn new() -> Self {
        Self::default()
    }

    /// Where to record what we spawn. Set once the library directory is known.
    pub fn set_runtime_file(&self, data_dir: &Path) {
        if let Ok(mut slot) = self.runtime_file.lock() {
            *slot = Some(data_dir.join(RUNTIME_FILE));
        }
    }

    fn track(&self, tracked: Tracked) {
        if !tracked.tree.covers_descendants() {
            // Windows only, and it means the job object was refused: this child
            // can still be stopped, but its own children now outlive it and a
            // crash strands the lot. Worth a line, because the symptom is a
            // second launch failing on a lock held by something invisible.
            logging::write(
                "shell",
                &format!(
                    "{}: could not track its process tree; its children may outlive it",
                    tracked.name
                ),
            );
        }
        if let Ok(mut children) = self.children.lock() {
            children.push(tracked);
        }
        self.persist();
    }

    fn persist(&self) {
        let Ok(slot) = self.runtime_file.lock() else {
            return;
        };
        let Some(path) = slot.as_ref() else { return };
        let Ok(children) = self.children.lock() else {
            return;
        };
        let records: Vec<Record> = children
            .iter()
            .map(|c| Record {
                name: c.name.to_string(),
                pid: c.child.id() as i32,
                pgid: c.tree.group_id(),
                exe: c.exe.to_string_lossy().into_owned(),
            })
            .collect();
        if let Ok(json) = serde_json::to_string(&records) {
            let _ = std::fs::write(path, json);
        }
    }

    /// Whether the named child is still in the set; `shutdown` empties it.
    pub fn is_tracked(&self, name: &str) -> bool {
        self.children
            .lock()
            .is_ok_and(|children| children.iter().any(|c| c.name == name))
    }

    /// Has the named child exited? `None` means it is still running.
    pub fn exited(&self, name: &str) -> Option<ExitStatus> {
        let mut children = self.children.lock().ok()?;
        let tracked = children.iter_mut().find(|c| c.name == name)?;
        tracked.child.try_wait().ok().flatten()
    }

    /// The last lines the named child wrote, oldest first.
    pub fn tail(&self, name: &str) -> Vec<String> {
        let Ok(children) = self.children.lock() else {
            return Vec::new();
        };
        children
            .iter()
            .find(|c| c.name == name)
            .and_then(|c| c.tail.lock().ok().map(|t| t.iter().cloned().collect()))
            .unwrap_or_default()
    }

    /// Terminate both children and everything they spawned.
    ///
    /// Ask, then signal, then kill. The backend is asked over HTTP because
    /// **Windows has no SIGTERM**, and that request is what runs `lifespan`'s
    /// shutdown there at all -- the enrichment worker drains, ingestion jobs
    /// cancel, and every task registry empties before the database closes.
    /// Skipping it cuts post-ingest work mid-write and leaves SQLite, LanceDB
    /// and Kuzu disagreeing.
    ///
    /// It runs on macOS too, deliberately: a path taken only on the platform
    /// nobody here can test is a path nobody tests.
    ///
    /// What follows goes to the whole tree, not the leader: ollama's model
    /// runners are its children and killing only the leader used to strand
    /// them. The grace period matters because a hard kill leaves SQLite's WAL
    /// unmerged and Kuzu's exclusive lock is only released when the holder
    /// actually dies -- which is why the ask above is the only graceful path
    /// on Windows, where `request_stop` already terminates.
    pub fn shutdown(&self) {
        let Ok(mut children) = self.children.lock() else {
            return;
        };
        if children.is_empty() {
            return;
        }

        for tracked in children.iter() {
            // A second SIGTERM while uvicorn is already unwinding sets its
            // `force_exit` and abandons the drain -- the exact work this
            // request exists to run. So what accepts is not also signalled;
            // the deadline below is what covers a backend that lied.
            if tracked.stop.as_ref().is_some_and(ask_to_stop) {
                logging::write(
                    "shell",
                    &format!("{} accepted the stop request", tracked.name),
                );
                continue;
            }
            logging::write("shell", &format!("stopping {}", tracked.name));
            tracked.tree.request_stop();
        }

        let deadline = Instant::now() + TERM_GRACE;
        for tracked in children.iter_mut() {
            while Instant::now() < deadline {
                match tracked.child.try_wait() {
                    Ok(Some(_)) => break,
                    Ok(None) => std::thread::sleep(Duration::from_millis(100)),
                    Err(_) => break,
                }
            }
        }

        for tracked in children.iter_mut() {
            if matches!(tracked.child.try_wait(), Ok(None)) {
                logging::write("shell", &format!("{} did not stop, killing", tracked.name));
                tracked.tree.kill();
            }
            let _ = tracked.child.kill();
            let _ = tracked.child.wait();
        }
        children.clear();
        drop(children);

        if let Ok(slot) = self.runtime_file.lock() {
            if let Some(path) = slot.as_ref() {
                let _ = std::fs::remove_file(path);
            }
        }
    }
}

/// Ask a child to stop politely, over the port we gave it. True if it accepted.
///
/// Best effort by construction: a backend that is already dead, still starting,
/// or wedged refuses the connection or never answers, and the caller falls
/// through to the signal. Every step is bounded by `ASK_TIMEOUT`, because this
/// runs between the user clicking close and the window going away.
///
/// Written by hand rather than through an HTTP client: one fixed request to
/// loopback with a known body length does not justify pulling a client and its
/// TLS stack into a shell that makes no other request.
fn ask_to_stop(stop: &StopRequest) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], stop.port));
    let Ok(mut socket) = TcpStream::connect_timeout(&addr, ASK_TIMEOUT) else {
        return false;
    };
    let _ = socket.set_write_timeout(Some(ASK_TIMEOUT));
    let _ = socket.set_read_timeout(Some(ASK_TIMEOUT));

    let request = format!(
        "POST /setup/shutdown HTTP/1.1\r\n\
         Host: 127.0.0.1:{port}\r\n\
         X-Luminary-Shutdown-Token: {token}\r\n\
         Content-Length: 0\r\n\
         Connection: close\r\n\r\n",
        port = stop.port,
        token = stop.token,
    );
    if socket.write_all(request.as_bytes()).is_err() {
        return false;
    }

    // 202 and nothing else. A 403 means the token did not match, which is a
    // defect worth falling through to the signal rather than papering over.
    let mut response = String::new();
    let _ = socket.read_to_string(&mut response);
    response.starts_with("HTTP/1.1 202")
}

/// A secret only this process and the backend it spawns know.
///
/// The API is unauthenticated on localhost and CSRF is deliberately open, so
/// any page in any tab can POST to the backend. Without this, the shutdown
/// endpoint would be a button for closing someone else's app.
fn shutdown_token() -> String {
    let mut bytes = [0u8; 32];
    if getrandom::fill(&mut bytes).is_err() {
        // Never a fixed fallback: a guessable token is worse than no endpoint,
        // and an empty one is refused by the backend outright.
        return String::new();
    }
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Kill anything a previous run left behind, before opening the library.
///
/// A crash or force-quit never delivers `RunEvent::Exit`, so the children
/// survive; Kuzu's exclusive lock then blocks the next launch outright.
///
/// The executable check is the safety property, not an optimisation. Pids are
/// recycled, and killing by pid alone would eventually kill a stranger's
/// process -- including the user's own long-running `ollama serve`.
pub fn reap_leftovers(data_dir: &Path) {
    let path = data_dir.join(RUNTIME_FILE);
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return;
    };
    let Ok(records) = serde_json::from_str::<Vec<Record>>(&raw) else {
        let _ = std::fs::remove_file(&path);
        return;
    };

    for record in records {
        if record.pid <= 1 || !alive(record.pid) {
            continue;
        }
        let actual = executable_of(record.pid);
        if is_ours(&record, actual.as_deref()) {
            logging::write(
                "shell",
                &format!(
                    "reaping orphaned {} from a previous run (pid {})",
                    record.name, record.pid
                ),
            );
            luminary_host::kill_stale_tree(record.pid, record.pgid);
        } else {
            logging::write(
                "shell",
                &format!(
                    "pid {} is now {:?}, not ours -- leaving it alone",
                    record.pid,
                    actual.unwrap_or_else(|| "unreadable".into())
                ),
            );
        }
    }
    let _ = std::fs::remove_file(&path);
}

/// Is the process now holding this pid the one we recorded?
///
/// The safety property of reaping. Pids are recycled, so killing by pid alone
/// would eventually kill a stranger's process -- including the user's own
/// long-running `ollama serve`, which is exactly the binary name we look for.
fn is_ours(record: &Record, actual_exe: Option<&str>) -> bool {
    actual_exe.is_some_and(|exe| exe == record.exe)
}

/// Ask the OS for a free port, then release it.
///
/// Fixed ports collide with a user's own Ollama on 11434, or with a Luminary
/// installed the old way on 7820.
pub fn free_port() -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| format!("no free port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("no local addr: {e}"))?
        .port();
    drop(listener);
    Ok(port)
}

const PORT_FILE: &str = "backend.port";

/// The backend's port: last launch's if it is still free, else a new one, remembered.
///
/// `tailscale serve` forwards a phone to a fixed port (#535), so a port that moved on every
/// launch would cut the phone off at each restart. A taken port still falls back to a free one.
pub fn backend_port(data_dir: &Path) -> Result<u16, String> {
    let path = data_dir.join(PORT_FILE);
    let last = std::fs::read_to_string(&path)
        .ok()
        .and_then(|s| s.trim().parse::<u16>().ok())
        .filter(|&p| p != 0 && TcpListener::bind(("127.0.0.1", p)).is_ok());
    let port = match last {
        Some(p) => p,
        None => free_port()?,
    };
    // Best effort: an unwritable file only means a new port next time.
    let _ = std::fs::write(&path, port.to_string());
    Ok(port)
}

/// Drain both pipes into the log, keeping the tail for the failure screen.
///
/// Both must be read, not just logged: an undrained pipe fills its 64KB buffer
/// and then blocks the child on its next write. uvicorn logs to stderr, so
/// piping it without a reader wedges the backend a few seconds into startup.
fn stream_output(child: &mut Child, tag: &'static str) -> Arc<Mutex<VecDeque<String>>> {
    let tail = Arc::new(Mutex::new(VecDeque::with_capacity(TAIL_LINES)));

    for stream in [
        child
            .stdout
            .take()
            .map(|s| Box::new(s) as Box<dyn std::io::Read + Send>),
        child
            .stderr
            .take()
            .map(|s| Box::new(s) as Box<dyn std::io::Read + Send>),
    ]
    .into_iter()
    .flatten()
    {
        let tail = tail.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stream).lines().map_while(Result::ok) {
                logging::write(tag, &line);
                if let Ok(mut tail) = tail.lock() {
                    if tail.len() == TAIL_LINES {
                        tail.pop_front();
                    }
                    tail.push_back(line);
                }
            }
        });
    }
    tail
}

/// Read one key out of the library's `.env`, the same file the backend reads.
///
/// Ollama is spawned before the backend exists, so this cannot come from Python.
/// Minimal on purpose; anything unparsed falls back to the caller's default.
fn env_file_value(data_dir: &Path, key: &str) -> Option<String> {
    let text = std::fs::read_to_string(data_dir.join(".env")).ok()?;
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line.strip_prefix("export ").unwrap_or(line);
        // Skipped, not end-of-file: `?` here would ignore every later key.
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        if k.trim() != key {
            continue;
        }
        let v = v.trim();
        let v = v
            .strip_prefix('"')
            .and_then(|s| s.strip_suffix('"'))
            .unwrap_or(v);
        let v = v
            .strip_prefix('\'')
            .and_then(|s| s.strip_suffix('\''))
            .unwrap_or(v);
        return Some(v.to_string());
    }
    None
}

/// Physical RAM in GB, or `None` if the kernel will not say.
/// Rounded up, as every RAM reader is (I-56).
fn total_memory_gb() -> Option<u64> {
    luminary_host::total_memory_bytes().map(|bytes| bytes.div_ceil(1_073_741_824))
}

/// How many requests the bundled Ollama serves concurrently (I-31).
///
/// `.env` wins; otherwise sized from RAM, since a drag-installed DMG has no
/// install step to ask in. Each slot costs a full KV cache, so under 24GB gets
/// one. The auto path never exceeds 2 -- past that the win is bandwidth-bound.
fn ollama_num_parallel(data_dir: &Path) -> u32 {
    if let Some(n) = env_file_value(data_dir, "OLLAMA_NUM_PARALLEL").and_then(|v| v.parse().ok()) {
        return u32::clamp(n, 1, 8);
    }
    match total_memory_gb() {
        Some(gb) if gb >= 24 => 2,
        _ => 1,
    }
}

/// How many models the bundled Ollama keeps resident at once.
///
/// Ollama's own default is 3, which on a 16GB machine means a 3B chat model and
/// a 7B vision model co-resident for the whole `OLLAMA_KEEP_ALIVE` window after
/// one PDF that touches both -- roughly 9GB held for 30 minutes with nothing
/// running. `scripts/install.sh` and `scripts/bootstrap.sh` have always capped
/// this; the drag-installed DMG had no install step to do it in, so it inherited
/// the default and was the only path that could reach that state.
///
/// **The band is 16GB, matching `memory_profile.MAX_RESIDENT`.** This is the
/// fourth site that sizes a machine, after the two installers and `bootstrap.sh`,
/// and it is the only one with no install step to ask in -- so when the floor
/// moved to 16GB and the other three followed, this one was left on the old
/// 24GB split and no test could see it. A backend that resolves a text model
/// plus a reader against a runtime permitted only one is the I-31 disagreement
/// in its worst direction: the pair is chosen, and then evicted on every switch.
/// `backend/tests/test_installer_models.py` reads this file and fails if the
/// band drifts from the profile again.
///
/// Under the floor this stays at one. The app will not ask for two there --
/// `fits_together` budgets a resident set at half the machine, so a 12GB host
/// resolves a single shared model whatever this says -- but this is the one
/// sizing site that runs on a machine nobody configured, and holding two models
/// for a 30-minute keep-alive window is a cost paid by the user's whole desktop,
/// not just by Luminary.
fn ollama_max_loaded_models(data_dir: &Path) -> u32 {
    if let Some(n) =
        env_file_value(data_dir, "OLLAMA_MAX_LOADED_MODELS").and_then(|v| v.parse().ok())
    {
        // Clamped tighter than the parallel slots: a second resident model costs
        // its whole weight, not a KV cache, and past a handful the setting only
        // describes swap.
        return u32::clamp(n, 1, 4);
    }
    match total_memory_gb() {
        Some(gb) if gb >= 16 => 2,
        _ => 1,
    }
}

/// The bound compose, install.sh and install.ps1 already set. Not zero: the
/// cache does pay off for a non-hybrid model.
const OLLAMA_CACHE_RAM_MIB: u32 = 512;

/// llama-server's host-RAM prompt cache in MiB (I-64). Unset, it is 8192, and
/// `base_env` clears whatever the user exported. `.env` wins, capped at 2048.
fn ollama_cache_ram_mib(data_dir: &Path) -> u32 {
    env_file_value(data_dir, "LLAMA_ARG_CACHE_RAM")
        .and_then(|v| v.parse().ok())
        .map_or(OLLAMA_CACHE_RAM_MIB, |n: u32| n.min(2048))
}

/// `engine` is what `stage::engine_dir` returned.
pub fn spawn_ollama(
    sup: &Supervisor,
    engine: &Path,
    data_dir: &Path,
    port: u16,
) -> Result<(), String> {
    let binary = engine.join(OLLAMA_BINARY);
    if !binary.is_file() {
        return Err(format!("no ollama binary at {binary:?}"));
    }
    let models = data_dir.join("ollama/models");
    std::fs::create_dir_all(&models).map_err(|e| format!("could not create {models:?}: {e}"))?;

    let mut cmd = Command::new(&binary);
    base_env(&mut cmd)
        .arg("serve")
        .env("OLLAMA_HOST", format!("127.0.0.1:{port}"))
        .env("OLLAMA_MODELS", &models)
        // Reaches only the runner child; must name the tree the binary runs from.
        .env("OLLAMA_LIBRARY_PATH", engine.join(OLLAMA_LIBRARY_DIR))
        .env("OLLAMA_KEEP_ALIVE", "30m")
        .env(
            "LLAMA_ARG_CACHE_RAM",
            ollama_cache_ram_mib(data_dir).to_string(),
        )
        .env(
            "OLLAMA_NUM_PARALLEL",
            ollama_num_parallel(data_dir).to_string(),
        )
        .env(
            "OLLAMA_MAX_LOADED_MODELS",
            ollama_max_loaded_models(data_dir).to_string(),
        )
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("could not start ollama: {e}"))?;
    let tree = luminary_host::adopt(&child);
    let tail = stream_output(&mut child, "ollama");
    sup.track(Tracked {
        // Ollama has no stop endpoint, so it takes the signal. On Windows that
        // means it is terminated: there is no polite alternative, and it holds
        // no store of ours to corrupt.
        stop: None,
        name: "ollama",
        child,
        tree,
        exe: binary,
        tail,
    });
    Ok(())
}

pub fn spawn_backend(
    sup: &Supervisor,
    stage: &Path,
    data_dir: &Path,
    port: u16,
    ollama_port: u16,
) -> Result<(), String> {
    let python = stage.join(PYTHON_BINARY);
    if !python.is_file() {
        return Err(format!("no interpreter at {python:?}"));
    }

    let token = shutdown_token();
    let mut cmd = Command::new(&python);
    base_env(&mut cmd)
        // -I isolates the interpreter: no PYTHONPATH, no PYTHONHOME, no user
        // site, so a user's own Python cannot leak into ours.
        .args([
            "-I",
            "-m",
            "uvicorn",
            "app.main:app",
            "--host",
            "127.0.0.1",
            "--port",
            &port.to_string(),
            "--no-access-log",
        ])
        // Settings reads `.env` relative to the working directory, and a
        // GUI-launched process starts at `/`. Pointing it at the library turns
        // that into a user-editable config file in a findable place.
        .current_dir(data_dir)
        .env("LUMINARY_APP_ROOT", stage)
        .env("DATA_DIR", data_dir)
        .env("LUMINARY_MODE", "public")
        .env("OLLAMA_URL", format!("http://127.0.0.1:{ollama_port}"))
        // Must match spawn_ollama: the backend sizes its semaphore from this,
        // and a narrower one would leave the server's extra slots idle.
        .env(
            "OLLAMA_NUM_PARALLEL",
            ollama_num_parallel(data_dir).to_string(),
        )
        .env("PATH", bundled_path(stage))
        .env("PYTHONUNBUFFERED", "1")
        .env("PYTHONDONTWRITEBYTECODE", "1")
        // Lets the backend exit on its own if this process dies without ever
        // getting the chance to stop it.
        .env("LUMINARY_PARENT_PID", std::process::id().to_string())
        .env("LUMINARY_SHUTDOWN_TOKEN", &token)
        // The in-app "Report this problem" attaches the tail of this file.
        .env("LUMINARY_LOG_FILE", logging::path().unwrap_or_default())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("could not start backend: {e}"))?;
    let tree = luminary_host::adopt(&child);
    let tail = stream_output(&mut child, "backend");
    sup.track(Tracked {
        name: "backend",
        child,
        tree,
        exe: python,
        tail,
        stop: (!token.is_empty()).then_some(StopRequest { port, token }),
    });
    Ok(())
}

/// Console scripts the backend spawns by name, plus the system minimum.
fn bundled_path(stage: &Path) -> String {
    let mut parts: Vec<PathBuf> = vec![stage.join(SCRIPTS_DIR)];
    parts.extend(SYSTEM_PATH.iter().map(PathBuf::from));
    parts
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join(PATH_SEPARATOR)
}

/// Start from an empty environment so a user's DYLD_*, PYTHON* or VIRTUAL_ENV
/// cannot reach either child, then add back only what is needed.
///
/// The allow-list is per-platform because what "needed" means is: unix wants
/// `HOME`, and Windows needs `SystemRoot` and a temp directory before CPython
/// will start at all -- `_bootlocale`, `tempfile` and every DLL load path are
/// resolved through them. Carrying `PATH` over is pointless in both cases;
/// each caller sets its own.
fn base_env(cmd: &mut Command) -> &mut Command {
    cmd.env_clear();
    for key in INHERITED_ENV {
        if let Ok(value) = std::env::var(key) {
            cmd.env(key, value);
        }
    }
    cmd.env("PATH", SYSTEM_PATH.join(PATH_SEPARATOR));
    // Ollama is Go and reads only these, never the registry (#155).
    cmd.envs(luminary_host::proxy_env());
    luminary_host::before_spawn(cmd)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A backend that answers once with `status`, and reports what it was sent.
    ///
    /// A real socket, because the request is hand-written: a missing blank line
    /// or a wrong header name is invisible to a mocked writer and fatal here.
    fn fake_backend(status: &'static str) -> (u16, std::sync::mpsc::Receiver<String>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind");
        let port = listener.local_addr().unwrap().port();
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let Ok((mut socket, _)) = listener.accept() else {
                return;
            };
            let mut request = String::new();
            let mut buf = [0u8; 512];
            // Read until the headers end. Content-Length is 0, so that is all.
            while let Ok(n) = socket.read(&mut buf) {
                if n == 0 {
                    break;
                }
                request.push_str(&String::from_utf8_lossy(&buf[..n]));
                if request.contains("\r\n\r\n") {
                    break;
                }
            }
            let _ = tx.send(request);
            let _ = socket
                .write_all(format!("HTTP/1.1 {status}\r\nContent-Length: 0\r\n\r\n").as_bytes());
        });
        (port, rx)
    }

    #[test]
    fn a_backend_that_accepts_is_not_also_signalled() {
        let (port, sent) = fake_backend("202 Accepted");
        let stop = StopRequest {
            port,
            token: "the-secret".into(),
        };

        assert!(ask_to_stop(&stop));

        let request = sent
            .recv_timeout(Duration::from_secs(5))
            .expect("no request");
        assert!(
            request.starts_with("POST /setup/shutdown HTTP/1.1\r\n"),
            "{request}"
        );
        assert!(
            request.contains("X-Luminary-Shutdown-Token: the-secret\r\n"),
            "{request}"
        );
        // Without it the server waits for a body that never comes, and the quit
        // path blocks until the read timeout instead of returning.
        assert!(request.contains("Content-Length: 0\r\n"), "{request}");
        assert!(request.ends_with("\r\n\r\n"), "{request}");
    }

    #[test]
    fn a_refused_token_falls_through_to_the_signal() {
        // 403 means the secret did not match, which is a defect. Reporting it as
        // accepted would leave the backend running and unsignalled.
        let (port, _sent) = fake_backend("403 Forbidden");
        assert!(!ask_to_stop(&StopRequest {
            port,
            token: "wrong".into()
        }));
    }

    #[test]
    fn nothing_listening_is_not_an_acceptance() {
        // The ordinary case: the backend already died, or never started.
        let port = free_port().expect("a free port");
        assert!(!ask_to_stop(&StopRequest {
            port,
            token: "the-secret".into()
        }));
    }

    #[test]
    fn every_launch_gets_its_own_token() {
        let (a, b) = (shutdown_token(), shutdown_token());
        assert_eq!(a.len(), 64, "32 bytes, hex");
        assert_ne!(a, b);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        // Header-safe by construction; a token with a newline in it would let
        // the request carry headers we did not write.
        assert!(!a.contains(['\r', '\n', ' ', ':']));
    }

    fn record(exe: &str) -> Record {
        Record {
            name: "ollama".into(),
            pid: 4242,
            pgid: 4242,
            exe: exe.into(),
        }
    }

    #[test]
    fn a_matching_executable_is_ours_to_reap() {
        let r = record("/Applications/Luminary.app/Contents/Resources/ollama/ollama");
        assert!(is_ours(
            &r,
            Some("/Applications/Luminary.app/Contents/Resources/ollama/ollama")
        ));
    }

    #[test]
    fn a_users_own_ollama_on_a_recycled_pid_is_never_killed() {
        let r = record("/Applications/Luminary.app/Contents/Resources/ollama/ollama");
        // Same binary name, different install: theirs, not ours.
        assert!(!is_ours(&r, Some("/usr/local/bin/ollama")));
        assert!(!is_ours(
            &r,
            Some("/Applications/Ollama.app/Contents/MacOS/ollama")
        ));
    }

    #[test]
    fn the_backend_keeps_its_port_across_launches_while_it_is_free() {
        let dir = std::env::temp_dir().join(format!("luminary-port-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();

        let first = backend_port(&dir).expect("a port");
        assert_eq!(backend_port(&dir).expect("a port"), first);

        // Taken by something else: a new port, remembered for next time.
        let held = TcpListener::bind(("127.0.0.1", first)).expect("hold the port");
        let moved = backend_port(&dir).expect("a port");
        assert_ne!(moved, first);
        drop(held);
        assert_eq!(backend_port(&dir).expect("a port"), moved);

        std::fs::write(dir.join(PORT_FILE), b"not a port").unwrap();
        assert_ne!(backend_port(&dir).expect("a port"), 0);

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_library_env_overrides_the_memory_sized_default() {
        let dir = std::env::temp_dir().join(format!("luminary-env-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();

        std::fs::write(dir.join(".env"), b"OLLAMA_NUM_PARALLEL=2\n").unwrap();
        assert_eq!(ollama_num_parallel(&dir), 2);

        // Quoted, exported, and above anything the auto path would ever pick.
        std::fs::write(dir.join(".env"), b"export OLLAMA_NUM_PARALLEL=\"4\"\n").unwrap();
        assert_eq!(ollama_num_parallel(&dir), 4);
        std::fs::write(dir.join(".env"), b"OLLAMA_NUM_PARALLEL=999\n").unwrap();
        assert_eq!(ollama_num_parallel(&dir), 8);

        // An explicit 1 pins a big machine down to one slot.
        std::fs::write(dir.join(".env"), b"OLLAMA_NUM_PARALLEL=1\n").unwrap();
        assert_eq!(ollama_num_parallel(&dir), 1);

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn an_unparseable_env_falls_back_to_the_memory_sized_default() {
        let dir = std::env::temp_dir().join(format!("luminary-envbad-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let auto = ollama_num_parallel(&dir); // no .env at all

        for bad in [
            &b"# comment\nVISION_MODEL=ollama/qwen2.5vl:7b\n"[..],
            &b"OLLAMA_NUM_PARALLEL=lots\n"[..],
            &b"OLLAMA_NUM_PARALLEL=-1\n"[..],
        ] {
            std::fs::write(dir.join(".env"), bad).unwrap();
            assert_eq!(ollama_num_parallel(&dir), auto);
        }

        // A key after a malformed line is still found: that line is skipped,
        // not treated as the end of the file.
        std::fs::write(dir.join(".env"), b"GARBAGE\nOLLAMA_NUM_PARALLEL=3\n").unwrap();
        assert_eq!(ollama_num_parallel(&dir), 3);

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_small_machine_never_holds_two_models_resident() {
        let dir = std::env::temp_dir().join(format!("luminary-envmax-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();

        // The whole point: never Ollama's default of 3 on an unknown machine.
        // 16GB is the supported floor and the band `MAX_RESIDENT` uses; this
        // sat at 24 after the floor moved, so a 24GB DMG got one slot while the
        // backend resolved a pair against it.
        let gb = total_memory_gb().expect("every supported host reports its RAM");
        assert_eq!(ollama_max_loaded_models(&dir), if gb >= 16 { 2 } else { 1 });

        std::fs::write(dir.join(".env"), b"OLLAMA_MAX_LOADED_MODELS=2\n").unwrap();
        assert_eq!(ollama_max_loaded_models(&dir), 2);

        // A second resident model costs its whole weight, so the clamp is
        // tighter than the one on parallel slots.
        std::fs::write(dir.join(".env"), b"OLLAMA_MAX_LOADED_MODELS=99\n").unwrap();
        assert_eq!(ollama_max_loaded_models(&dir), 4);

        // Unparseable falls back to the memory-sized default rather than to
        // Ollama's, which is the value this function exists to displace.
        for bad in [
            &b"OLLAMA_MAX_LOADED_MODELS=several\n"[..],
            &b"OLLAMA_MAX_LOADED_MODELS=-2\n"[..],
        ] {
            std::fs::write(dir.join(".env"), bad).unwrap();
            assert_eq!(ollama_max_loaded_models(&dir), if gb >= 16 { 2 } else { 1 });
        }

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn memory_sizing_never_opts_a_small_machine_into_a_second_kv_cache() {
        let gb = total_memory_gb().expect("every supported host reports its RAM");
        assert!(gb >= 4, "implausible RAM reading: {gb}GB");

        let dir = std::env::temp_dir().join(format!("luminary-envmem-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // The auto path is a two-way choice and never exceeds 2; more than that
        // is opt-in through .env only.
        assert_eq!(ollama_num_parallel(&dir), if gb >= 24 { 2 } else { 1 });
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_prompt_cache_is_bounded_whatever_env_says() {
        let dir = std::env::temp_dir().join(format!("luminary-envcache-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // Unset is the case that held 8 GiB in a qwen3.5 server (I-64).
        assert_eq!(ollama_cache_ram_mib(&dir), 512);

        std::fs::write(dir.join(".env"), b"LLAMA_ARG_CACHE_RAM=0\n").unwrap();
        assert_eq!(ollama_cache_ram_mib(&dir), 0);

        // -1 is llama.cpp's "no limit": unparseable as u32, so it falls back.
        for (line, want) in [
            (&b"LLAMA_ARG_CACHE_RAM=8192\n"[..], 2048),
            (&b"LLAMA_ARG_CACHE_RAM=-1\n"[..], 512),
            (&b"LLAMA_ARG_CACHE_RAM=lots\n"[..], 512),
        ] {
            std::fs::write(dir.join(".env"), line).unwrap();
            assert_eq!(ollama_cache_ram_mib(&dir), want);
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn an_unreadable_or_exited_process_is_left_alone() {
        let r = record("/Applications/Luminary.app/Contents/Resources/ollama/ollama");
        assert!(!is_ours(&r, None));
    }

    #[test]
    fn our_own_pid_resolves_to_our_own_executable() {
        let pid = std::process::id() as i32;
        assert!(alive(pid));
        // Proves the ps lookup that the safety check depends on actually works.
        assert!(executable_of(pid).is_some_and(|exe| !exe.is_empty()));
    }

    #[test]
    fn reaping_a_missing_or_corrupt_runtime_file_is_harmless() {
        let dir = std::env::temp_dir().join(format!("luminary-reap-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();

        reap_leftovers(&dir); // no file at all

        std::fs::write(dir.join(RUNTIME_FILE), b"not json").unwrap();
        reap_leftovers(&dir);
        assert!(
            !dir.join(RUNTIME_FILE).exists(),
            "corrupt file must be cleared"
        );

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_dead_backend_is_reported_until_shutdown_forgets_it() {
        use std::os::unix::process::CommandExt;

        let sup = Supervisor::new();
        let mut child = Command::new("sh")
            .args(["-c", "exit 3"])
            .process_group(0)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let tree = luminary_host::adopt(&child);
        let tail = stream_output(&mut child, "backend");
        sup.track(Tracked {
            name: "backend",
            child,
            tree,
            exe: PathBuf::from("sh"),
            tail,
            stop: None,
        });

        let deadline = Instant::now() + Duration::from_secs(5);
        while sup.exited("backend").is_none() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(sup.is_tracked("backend"));
        assert_eq!(sup.exited("backend").and_then(|s| s.code()), Some(3));

        sup.shutdown();
        assert!(
            !sup.is_tracked("backend"),
            "a stopped app must not read as a crash"
        );
    }
}
