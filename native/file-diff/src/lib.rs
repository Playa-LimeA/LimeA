mod myers;
mod patch;

use napi::{Env, Result, Task, bindgen_prelude::AsyncTask};
use napi_derive::napi;
use patch::{Budget, Patch};
use std::{
    borrow::Cow,
    time::{Duration, Instant},
};

fn normalize(text: &str) -> Cow<'_, str> {
    if text.contains('\r') {
        Cow::Owned(text.replace("\r\n", "\n"))
    } else {
        Cow::Borrowed(text)
    }
}

fn lines(text: &str) -> Option<Vec<&str>> {
    // Every valid 256 KiB snapshot fits, even if it consists solely of LFs.
    // Do not allocate millions of entries for a large pre-edit file.
    const MAX_LINES: usize = 256 * 1024;
    let lines: Vec<_> = text.split_inclusive('\n').take(MAX_LINES + 1).collect();
    (lines.len() <= MAX_LINES).then_some(lines)
}

fn stripped(lines: &[&str]) -> Vec<String> {
    lines
        .iter()
        .map(|line| line.replace([' ', '\t'], ""))
        .collect()
}

fn compute(
    before: &str,
    after: &str,
    ignore_whitespace: bool,
    budget: Budget,
    deadline: Instant,
) -> Option<Patch> {
    if Instant::now() >= deadline || before.len() > 16 * 1024 * 1024 || after.len() > 256 * 1024 {
        return None;
    }
    let (before, after) = (normalize(before), normalize(after));
    let (old, new) = (lines(&before)?, lines(&after)?);
    let trace = budget.lines != 0;
    let delta = if ignore_whitespace {
        // Keep one key per original line, even for whitespace-only EOF.
        let (a, b) = (stripped(&old), stripped(&new));
        let a: Vec<_> = a.iter().map(String::as_str).collect();
        let b: Vec<_> = b.iter().map(String::as_str).collect();
        myers::compare(&a, &b, trace, deadline)?
    } else {
        myers::compare(&old, &new, trace, deadline)?
    };
    let mut patch = Patch {
        added: delta.added,
        removed: delta.removed,
        hunks: Vec::new(),
        truncated: false,
    };
    if trace {
        patch.render(&delta.changes, &old, &new, budget);
    }
    (Instant::now() < deadline).then_some(patch)
}

#[napi(catch_unwind)]
pub fn diff(
    before: String,
    after: String,
    ignore_whitespace: bool,
    max_lines: u32,
    max_bytes: u32,
    timeout_ms: u32,
) -> Option<Patch> {
    let budget = Budget {
        lines: max_lines as usize,
        bytes: max_bytes as usize,
        preview: false,
    };
    compute(
        &before,
        &after,
        ignore_whitespace,
        budget,
        Instant::now() + Duration::from_millis(timeout_ms.into()),
    )
}

pub struct Preview {
    before: String,
    after: String,
    budget: u32,
    deadline: Instant,
}

impl Task for Preview {
    type Output = Option<Patch>;
    type JsValue = Option<Patch>;

    fn compute(&mut self) -> Result<Self::Output> {
        let budget = Budget {
            lines: self.budget as usize,
            bytes: usize::MAX,
            preview: true,
        };
        // AsyncTask runs outside the synchronous Node-API entry point. Never
        // let an optional preview unwind across the native worker callback.
        std::panic::catch_unwind(|| {
            compute(&self.before, &self.after, false, budget, self.deadline)
        })
        .map_err(|_| napi::Error::from_reason("File diff preview failed"))
    }

    fn resolve(&mut self, _: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

#[napi]
pub fn preview(
    before: String,
    after: String,
    max_lines: u32,
    timeout_ms: u32,
) -> AsyncTask<Preview> {
    AsyncTask::new(Preview {
        before,
        after,
        budget: max_lines,
        deadline: Instant::now() + Duration::from_millis(timeout_ms.into()),
    })
}
