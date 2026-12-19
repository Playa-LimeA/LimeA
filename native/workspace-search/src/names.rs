use memchr::memmem::Finder;
use napi::{Env, Error, Result, Task, bindgen_prelude::AsyncTask};
use napi_derive::napi;
use std::{
    cmp::Ordering,
    collections::BinaryHeap,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering::Relaxed},
    },
};

struct Candidate {
    path: Box<str>,
    folded: Option<Box<str>>,
    basename: usize,
    length: usize,
}

fn length(s: &str) -> usize {
    if s.is_ascii() {
        s.len()
    } else {
        s.encode_utf16().count()
    }
}

impl Candidate {
    fn new(path: &str, folded: &str) -> Self {
        Self {
            path: path.into(),
            folded: (path != folded).then(|| folded.into()),
            basename: folded.rfind('/').map_or(0, |pos| pos + 1),
            length: length(path),
        }
    }

    fn rank(&self, finder: &Finder<'_>) -> Option<Rank<'_>> {
        let path = self.folded.as_deref().unwrap_or(&self.path);
        let name = &path[self.basename..];
        let (tier, position) = if let Some(pos) = finder.find(name.as_bytes()) {
            let tier = if name.len() == finder.needle().len() {
                0
            } else if pos == 0 {
                1
            } else {
                2
            };
            (tier, length(&name[..pos]))
        } else {
            if self.basename == 0 {
                return None;
            }
            // A query containing '/' may straddle the last directory separator.
            let pos = finder.find(path.as_bytes())?;
            (3, length(&path[..pos]))
        };
        Some(Rank {
            key: (tier, position, self.length),
            path: &self.path,
        })
    }
}

#[derive(Eq, PartialEq)]
struct Rank<'a> {
    key: (u8, usize, usize),
    path: &'a str,
}

impl Ord for Rank<'_> {
    fn cmp(&self, other: &Self) -> Ordering {
        self.key.cmp(&other.key).then_with(|| {
            // ECMAScript compares UTF-16 code units, not Unicode scalar values.
            if self.path.is_ascii() && other.path.is_ascii() {
                self.path.cmp(other.path)
            } else {
                self.path.encode_utf16().cmp(other.path.encode_utf16())
            }
        })
    }
}

impl PartialOrd for Rank<'_> {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

#[napi]
#[derive(Default)]
pub struct NameIndex {
    paths: Arc<Vec<Candidate>>,
}

#[napi]
impl NameIndex {
    #[napi(constructor)]
    pub fn new() -> Self {
        Self::default()
    }

    // Only validated, NUL-free paths arrive here. JS folds a whole batch once,
    // keeping the same Unicode case tables as the query on every platform.
    #[napi]
    pub fn append(&mut self, paths: String, folded: String) -> Result<()> {
        let data = Arc::get_mut(&mut self.paths).ok_or_else(|| Error::from_reason("busy"))?;
        data.extend(
            paths
                .split('\0')
                .zip(folded.split('\0'))
                .map(|(path, lower)| Candidate::new(path, lower)),
        );
        Ok(())
    }

    #[napi]
    pub fn query(&self) -> NameQuery {
        NameQuery {
            paths: Arc::downgrade(&self.paths),
            cancelled: Arc::new(AtomicBool::new(false)),
        }
    }
}

#[napi]
pub struct NameQuery {
    paths: std::sync::Weak<Vec<Candidate>>,
    cancelled: Arc<AtomicBool>,
}

#[napi]
impl NameQuery {
    #[napi]
    pub fn search(&self, needle: String, prefix: String) -> Result<AsyncTask<MatchNames>> {
        Ok(AsyncTask::new(MatchNames {
            paths: self
                .paths
                .upgrade()
                .ok_or_else(|| Error::from_reason("closed"))?,
            cancelled: self.cancelled.clone(),
            needle,
            prefix,
        }))
    }

    #[napi]
    pub fn cancel(&self) {
        self.cancelled.store(true, Relaxed);
    }
}

pub struct MatchNames {
    paths: Arc<Vec<Candidate>>,
    needle: String,
    prefix: String,
    cancelled: Arc<AtomicBool>,
}

impl MatchNames {
    fn select(&self) -> Result<Vec<String>> {
        let finder = Finder::new(&self.needle);
        let mut best = BinaryHeap::with_capacity(200);
        for item in self.paths.iter() {
            if self.cancelled.load(Relaxed) {
                return Err(Error::from_reason("cancelled"));
            }
            if !item.path.starts_with(&self.prefix) {
                continue;
            }
            if let Some(rank) = item.rank(&finder) {
                if best.len() < 200 {
                    best.push(rank);
                } else if let Some(mut worst) = best.peek_mut()
                    && rank < *worst
                {
                    *worst = rank;
                }
            }
        }
        Ok(best
            .into_sorted_vec()
            .into_iter()
            .map(|item| item.path.to_owned())
            .collect())
    }
}

impl Task for MatchNames {
    type Output = Vec<String>;
    type JsValue = Vec<String>;

    fn compute(&mut self) -> Result<Self::Output> {
        std::panic::catch_unwind(|| self.select()).map_err(|_| Error::from_reason("EIO"))?
    }

    fn resolve(&mut self, _: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}
