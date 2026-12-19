use napi::{Env, Error, Result, Task, bindgen_prelude::AsyncTask};
use napi_derive::napi;
use std::{
    fs::{self, Metadata, ReadDir},
    io,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant, UNIX_EPOCH},
};

const BATCH_ITEMS: u32 = 512;
const BATCH_BYTES: usize = 256 * 1024;

fn failure(error: io::Error) -> Error {
    use io::ErrorKind::*;
    Error::from_reason(match error.kind() {
        NotFound => "ENOENT",
        NotADirectory => "ENOTDIR",
        PermissionDenied => "EACCES",
        _ => "EIO",
    })
}

fn changed() -> Error {
    Error::from_reason("path-changed")
}

fn text(path: &Path) -> Result<&str> {
    path.to_str().ok_or_else(|| Error::from_reason("EILSEQ"))
}

// Node's realpath returns DOS / UNC paths, Rust's canonicalize uses verbatim paths.
#[cfg(windows)]
fn same_path(expected: &Path, actual: &Path) -> Result<bool> {
    let (expected, actual) = (text(expected)?, text(actual)?);
    let (left, right) = if let Some(unc) = actual.strip_prefix(r"\\?\UNC\") {
        (expected.strip_prefix(r"\\").ok_or_else(changed)?, unc)
    } else {
        (expected, actual.strip_prefix(r"\\?\").unwrap_or(actual))
    };
    Ok(left.eq_ignore_ascii_case(right) || left.to_lowercase() == right.to_lowercase())
}

#[cfg(not(windows))]
fn same_path(expected: &Path, actual: &Path) -> Result<bool> {
    Ok(expected == actual)
}

fn check_cancelled(cancelled: &AtomicBool) -> Result<()> {
    if cancelled.load(Ordering::Relaxed) {
        return Err(Error::from_reason("cancelled"));
    }
    Ok(())
}

fn verify(path: &Path, directory: bool, cancelled: &AtomicBool) -> Result<Metadata> {
    check_cancelled(cancelled)?;
    let info = fs::symlink_metadata(path).map_err(failure)?;
    check_cancelled(cancelled)?;
    let correct_type = if directory {
        info.is_dir()
    } else {
        info.is_file()
    };
    if !correct_type || !same_path(path, &fs::canonicalize(path).map_err(failure)?)? {
        return Err(changed());
    }
    check_cancelled(cancelled)?;
    Ok(info)
}

// Match fs.Stats.mtimeMs, including the sub-millisecond part used to order ties.
fn modified(info: &Metadata) -> Result<f64> {
    let time = info.modified().map_err(failure)?;
    let millis = |d: Duration| d.as_secs() as f64 * 1000.0 + f64::from(d.subsec_nanos()) / 1e6;
    Ok(match time.duration_since(UNIX_EPOCH) {
        Ok(d) => millis(d),
        Err(e) => -millis(e.duration()),
    })
}

#[napi(object, object_from_js = false)]
pub struct Entry {
    pub path: String,
    pub kind: &'static str,
    pub mtime_ms: f64,
}

#[napi(object, object_from_js = false)]
pub struct Batch {
    pub entries: Vec<Entry>,
    pub visited: u32,
    pub status: &'static str,
}

struct Frame {
    directory: PathBuf,
    entries: ReadDir,
}

struct Walker {
    root: PathBuf,
    stack: Vec<Frame>,
    excluded: Vec<String>,
    // None is a single file-browser directory, including directories and links.
    maximum: Option<u32>,
    visited: u32,
}

impl Walker {
    fn enter(&mut self, directory: PathBuf, cancelled: &AtomicBool) -> Result<()> {
        verify(&directory, true, cancelled)?;
        let entries = fs::read_dir(&directory).map_err(failure)?;
        self.stack.push(Frame { directory, entries });
        Ok(())
    }

    fn batch(&mut self, cancelled: &AtomicBool, deadline: Option<Instant>) -> Result<Batch> {
        // Return candidates promptly even on slow volumes. The JS caller matches
        // each completed batch before asking for more within the same deadline.
        let yield_at = Instant::now() + Duration::from_millis(10);
        if self.stack.is_empty() {
            self.enter(self.root.clone(), cancelled)?;
        } else {
            verify(&self.root, true, cancelled)?;
        }
        let mut entries = Vec::new();
        let mut bytes = 0;
        let start = self.visited;
        let status = loop {
            check_cancelled(cancelled)?;
            let now = Instant::now();
            if deadline.is_some_and(|limit| now >= limit) {
                break "time-limit";
            }
            if self.visited - start >= BATCH_ITEMS
                || bytes >= BATCH_BYTES
                || (now >= yield_at && !entries.is_empty())
            {
                break "more";
            }
            let Some(frame) = self.stack.last_mut() else {
                break "done";
            };
            let Some(item) = frame.entries.next() else {
                verify(&frame.directory, true, cancelled)?;
                self.stack.pop();
                continue;
            };
            let item = item.map_err(failure)?;
            check_cancelled(cancelled)?;
            // Reaching the budget exactly does not imply that more entries exist.
            if self.maximum.is_some_and(|maximum| self.visited >= maximum) {
                break "entry-limit";
            }
            self.visited += 1;
            let kind = item.file_type().map_err(failure)?;
            if self.maximum.is_none() {
                let name = item
                    .file_name()
                    .into_string()
                    .map_err(|_| Error::from_reason("EILSEQ"))?;
                let kind = if kind.is_symlink() {
                    "symlink"
                } else if kind.is_dir() {
                    "directory"
                } else if kind.is_file() {
                    "file"
                } else {
                    "unknown"
                };
                bytes += name.len();
                entries.push(Entry {
                    path: name,
                    kind,
                    mtime_ms: 0.0,
                });
            } else if kind.is_dir() {
                let name = item.file_name();
                if !self.excluded.iter().any(|n| name == n.as_str()) {
                    self.enter(item.path(), cancelled)?;
                }
            } else if kind.is_file() {
                let path = item.path();
                let info = verify(&path, false, cancelled)?;
                let path = text(&path)?;
                bytes += path.len();
                entries.push(Entry {
                    path: path.to_owned(),
                    kind: "file",
                    mtime_ms: modified(&info)?,
                });
            }
        };
        Ok(Batch {
            entries,
            visited: self.visited,
            status,
        })
    }
}

#[napi]
pub struct DirectoryWalk {
    state: Arc<Mutex<Option<Walker>>>,
    cancelled: Arc<AtomicBool>,
}

#[napi]
impl DirectoryWalk {
    #[napi(constructor)]
    pub fn new(root: String, excluded: Vec<String>, maximum: Option<u32>) -> Self {
        Self {
            state: Arc::new(Mutex::new(Some(Walker {
                root: PathBuf::from(root),
                stack: Vec::new(),
                excluded,
                maximum,
                visited: 0,
            }))),
            cancelled: Arc::new(AtomicBool::new(false)),
        }
    }

    #[napi]
    pub fn read(&self, remaining_ms: Option<u32>) -> AsyncTask<ReadBatch> {
        AsyncTask::new(ReadBatch {
            state: self.state.clone(),
            cancelled: self.cancelled.clone(),
            deadline: remaining_ms.map(|ms| Instant::now() + Duration::from_millis(ms.into())),
        })
    }

    #[napi]
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::Relaxed);
        // Never block the JS thread on I/O. A pending read releases its stack on exit.
        if let Ok(mut state) = self.state.try_lock() {
            *state = None;
        }
    }
}

pub struct ReadBatch {
    state: Arc<Mutex<Option<Walker>>>,
    cancelled: Arc<AtomicBool>,
    deadline: Option<Instant>,
}

impl Task for ReadBatch {
    type Output = Batch;
    type JsValue = Batch;

    fn compute(&mut self) -> Result<Batch> {
        std::panic::catch_unwind(|| {
            let mut state = self.state.lock().map_err(|_| Error::from_reason("EIO"))?;
            let walker = state
                .as_mut()
                .ok_or_else(|| Error::from_reason("cancelled"))?;
            let batch = walker.batch(&self.cancelled, self.deadline);
            if self.cancelled.load(Ordering::Relaxed)
                || !matches!(&batch, Ok(b) if b.status == "more")
            {
                *state = None;
            }
            batch
        })
        .map_err(|_| Error::from_reason("EIO"))?
    }

    fn resolve(&mut self, _: Env, output: Batch) -> Result<Batch> {
        Ok(output)
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn windows_paths_compare_verbatim_drives_and_unc_shares() {
        let equal = |a: &str, b: &str| same_path(Path::new(a), Path::new(b)).unwrap();
        assert!(equal(r"C:\资料\A.txt", r"\\?\c:\资料\a.txt"));
        assert!(equal(r"\\Host\Share\dir", r"\\?\UNC\host\share\dir"));
        assert!(!equal(r"\\host\share\dir", r"\\?\UNC\host\other\dir"));
        assert!(!equal(r"C:\work\a", r"\\?\C:\work-2\a"));
    }
}
