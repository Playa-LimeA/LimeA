use crate::myers::Change;
use napi_derive::napi;

#[napi(object, object_from_js = false)]
pub struct Hunk {
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    pub lines: Vec<String>,
}

#[napi(object, object_from_js = false)]
pub struct Patch {
    pub added: u32,
    pub removed: u32,
    pub hunks: Vec<Hunk>,
    pub truncated: bool,
}

pub struct Budget {
    pub lines: usize,
    pub bytes: usize,
    pub preview: bool,
}

impl Budget {
    fn emit(&mut self, out: &mut Vec<String>, sign: char, line: &str) -> bool {
        let text = line.strip_suffix('\n').unwrap_or(line);
        if self.lines == 0 || self.bytes < text.len() + 1 {
            return false;
        }
        self.lines -= 1;
        self.bytes -= text.len() + 1;
        // Leave enough text for the tool's UTF-16 clipping and ellipsis, even
        // for a multi-megabyte line. The viewer instead has a byte budget.
        let end = if self.preview {
            text.floor_char_boundary(2052)
        } else {
            text.len()
        };
        out.push(format!("{sign}{}", &text[..end]));
        if !line.ends_with('\n') {
            const MARKER: &str = "\\ No newline at end of file";
            if self.lines == 0 || self.bytes < MARKER.len() {
                return false;
            }
            self.lines -= 1;
            self.bytes -= MARKER.len();
            out.push(MARKER.into());
        }
        true
    }
}

impl Patch {
    pub fn render(&mut self, changes: &[Change], old: &[&str], new: &[&str], mut budget: Budget) {
        const CONTEXT: usize = 3;
        let mut first = 0;
        while first < changes.len() {
            let mut last = first;
            while last + 1 < changes.len()
                && changes[last + 1].old.start - changes[last].old.end <= 2 * CONTEXT
            {
                last += 1;
            }
            let head = &changes[first];
            let tail = &changes[last];
            let before = CONTEXT.min(head.old.start).min(head.new.start);
            let after = CONTEXT.min(old.len() - tail.old.end);
            let old_start = head.old.start - before;
            let new_start = head.new.start - before;
            let mut hunk = Hunk {
                old_start: old_start as u32 + 1,
                new_start: new_start as u32 + 1,
                old_lines: (tail.old.end + after - old_start) as u32,
                new_lines: (tail.new.end + after - new_start) as u32,
                lines: Vec::new(),
            };

            // Equal lines use the new spelling when whitespace is ignored.
            let mut cursor = new_start;
            let lines = changes[first..=last]
                .iter()
                .flat_map(|change| {
                    let context = &new[cursor..change.new.start];
                    cursor = change.new.end;
                    context
                        .iter()
                        .map(|s| (' ', s))
                        .chain(old[change.old.clone()].iter().map(|s| ('-', s)))
                        .chain(new[change.new.clone()].iter().map(|s| ('+', s)))
                })
                .chain(
                    new[tail.new.end..tail.new.end + after]
                        .iter()
                        .map(|s| (' ', s)),
                );
            for (sign, line) in lines {
                if !budget.emit(&mut hunk.lines, sign, line) {
                    self.truncated = true;
                    break;
                }
            }
            if !hunk.lines.is_empty() {
                self.hunks.push(hunk);
            }
            if self.truncated {
                break;
            }
            first = last + 1;
        }
    }
}
