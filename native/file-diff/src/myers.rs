//! Shortest insert/delete script. Keep only the frontier and the non-empty
//! equal runs on its paths. The card needs only the distance, never a trace.
use std::{collections::HashMap, ops::Range, time::Instant};

pub struct Delta {
    pub added: u32,
    pub removed: u32,
    pub changes: Vec<Change>,
}

pub struct Change {
    pub old: Range<usize>,
    pub new: Range<usize>,
}

#[derive(Clone, Copy)]
struct Path {
    x: i32,
    tail: u32,
}

struct EqualRun {
    x: u32,
    y: u32,
    len: u32,
    previous: u32,
}

const UNREACHED: Path = Path { x: -1, tail: 0 };
const MAX_RUNS: usize = 1 << 20; // 16 MiB per comparison

fn traceback(
    mut tail: u32,
    runs: &[EqualRun],
    prefix: usize,
    mut x: usize,
    mut y: usize,
) -> Vec<Change> {
    let mut changes = Vec::new();
    while tail != 0 {
        let run = &runs[tail as usize - 1];
        let old_end = prefix + run.x as usize;
        let new_end = prefix + run.y as usize;
        if old_end != x || new_end != y {
            changes.push(Change {
                old: old_end..x,
                new: new_end..y,
            });
        }
        x = old_end - run.len as usize;
        y = new_end - run.len as usize;
        tail = run.previous;
    }
    if x != prefix || y != prefix {
        changes.push(Change {
            old: prefix..x,
            new: prefix..y,
        });
    }
    changes.reverse();
    changes
}

pub fn compare(old: &[&str], new: &[&str], trace: bool, deadline: Instant) -> Option<Delta> {
    let prefix = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    let (a, b) = (&old[prefix..], &new[prefix..]);
    let replace = || Delta {
        removed: a.len() as u32,
        added: b.len() as u32,
        changes: if trace && !(a.is_empty() && b.is_empty()) {
            vec![Change {
                old: prefix..old.len(),
                new: prefix..new.len(),
            }]
        } else {
            Vec::new()
        },
    };
    if a.is_empty() || b.is_empty() {
        return Some(replace());
    }
    // A local edit rarely needs a hash table. For a replacement, adjacent
    // duplicates can yield a different shortest path, so leave ties to Myers.
    let single = match a.len() as i32 - b.len() as i32 {
        0 if a.get(1) != b.first() && b.get(1) != a.first() && a[1..] == b[1..] => Some((1, 1)),
        1 if a[1..] == *b => Some((1, 0)),
        -1 if b[1..] == *a => Some((0, 1)),
        _ => None,
    };
    if let Some((removed, added)) = single {
        let mut changes = Vec::new();
        if trace {
            changes.push(Change {
                old: prefix..prefix + removed,
                new: prefix..prefix + added,
            });
        }
        return Some(Delta {
            added: added as u32,
            removed: removed as u32,
            changes,
        });
    }

    // Intern complete lines, including the newline. Hash collisions are resolved
    // by string equality. Zero denotes a new line absent from the old file.
    let mut ids = HashMap::with_capacity(a.len());
    let mut left = Vec::with_capacity(a.len());
    for (i, &line) in a.iter().enumerate() {
        if i % 4096 == 0 && Instant::now() >= deadline {
            return None;
        }
        left.push(*ids.entry(line).or_insert(i as u32 + 1));
    }
    let mut right = Vec::with_capacity(b.len());
    for (i, line) in b.iter().enumerate() {
        if i % 4096 == 0 && Instant::now() >= deadline {
            return None;
        }
        right.push(ids.get(line).copied().unwrap_or(0));
    }
    if right.iter().all(|&id| id == 0) {
        return Some(replace());
    }
    drop(ids);

    // Diagonal k = x - y. Successive distances occupy opposite parities, so
    // the previous frontier can be updated in place. Clip at both file ends.
    let (m, n) = (left.len() as i32, right.len() as i32);
    let origin = n + 1;
    let mut front = vec![UNREACHED; (m + n + 3) as usize];
    front[origin as usize] = Path { x: 0, tail: 0 };
    let mut runs = Vec::new();
    let (mut low, mut high) = (-1, 1);
    for d in 1..=m + n {
        if Instant::now() >= deadline {
            return None;
        }
        let (mut next_low, mut next_high) = (low - 1, high + 1);
        for k in (low..=high).step_by(2) {
            let index = (origin + k) as usize;
            let del = front[index - 1];
            let ins = front[index + 1];
            // Prefer an insertion when both moves reach the same x. This
            // produces deletions before additions, including repeated lines.
            let mut path = if ins.x > del.x {
                ins
            } else {
                Path {
                    x: del.x + 1,
                    tail: del.tail,
                }
            };
            let start = path.x;
            let mut y = start - k;
            while path.x < m && y < n && left[path.x as usize] == right[y as usize] {
                path.x += 1;
                y += 1;
            }
            if trace && path.x != start {
                if runs.len() >= MAX_RUNS {
                    return None;
                }
                runs.push(EqualRun {
                    x: path.x as u32,
                    y: y as u32,
                    len: (path.x - start) as u32,
                    previous: path.tail,
                });
                path.tail = runs.len() as u32;
            }
            if path.x == m && y == n {
                return Some(Delta {
                    added: ((d + n - m) / 2) as u32,
                    removed: ((d + m - n) / 2) as u32,
                    changes: if trace {
                        traceback(path.tail, &runs, prefix, old.len(), new.len())
                    } else {
                        Vec::new()
                    },
                });
            }
            front[index] = path;
            if path.x == m {
                next_high = next_high.min(k - 1);
            }
            if y == n {
                next_low = next_low.max(k + 1);
            }
        }
        low = next_low;
        high = next_high;
    }
    None
}
