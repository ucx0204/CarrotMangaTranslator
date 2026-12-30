//! Optional byte index for chapter list rows. It reads no files and never
//! creates or modifies a chapter. JS owns the schema, IDs, order and status.
//! Accept only well-formed JSON so a malformed block cannot disappear when
//! the summary reader skips its contents. Any refusal discards *all* spans.

#[derive(Copy, Clone)]
enum Context {
    Chapter,
    Pages,
    Page,
    Blocks,
    Other,
}

struct Scanner<'a> {
    bytes: usize,
    rest: &'a [u8],
    spans: &'a mut [u32],
    used: usize,
}

impl<'a> Scanner<'a> {
    fn skip_space(&mut self) {
        while let Some(tail) = self.rest.strip_prefix(b"        ") {
            self.rest = tail;
        }
        while matches!(self.rest.first(), Some(b' ' | b'\t' | b'\r' | b'\n')) {
            self.rest = &self.rest[1..];
        }
    }

    fn take(&mut self, ch: u8) -> bool {
        if self.rest.first() == Some(&ch) {
            self.rest = &self.rest[1..];
            true
        } else {
            false
        }
    }

    fn string(&mut self) -> Option<&'a [u8]> {
        if !self.take(b'"') {
            return None;
        }
        let raw = self.rest;
        // Generated lettering may contain several MiB of base64. The
        // vectorizable fast path stops before escapes, controls or quotes.
        if raw.starts_with(b"data:image/") {
            while let Some((chunk, tail)) = self.rest.split_first_chunk::<64>() {
                let special = chunk.iter().fold(0u8, |acc, &b| {
                    acc | u8::from(matches!(b, b'"' | b'\\' | 0..32))
                });
                if special != 0 {
                    break;
                }
                self.rest = tail;
            }
        }
        loop {
            let (&byte, tail) = self.rest.split_first()?;
            self.rest = tail;
            match byte {
                b'"' => return Some(&raw[..raw.len() - tail.len() - 1]),
                0..32 => return None,
                b'\\' => {
                    let (&esc, tail) = self.rest.split_first()?;
                    self.rest = tail;
                    match esc {
                        b'"' | b'\\' | b'/' | b'n' | b'b' | b'f' | b'r' | b't' => (),
                        b'u' if self.rest.get(..4)?.iter().all(u8::is_ascii_hexdigit) => {
                            self.rest = &self.rest[4..]
                        }
                        _ => return None,
                    }
                }
                _ => (),
            }
        }
    }

    fn digits(&mut self) -> Option<()> {
        let before = self.rest.len();
        while self.rest.first().is_some_and(u8::is_ascii_digit) {
            self.rest = &self.rest[1..];
        }
        (self.rest.len() != before).then_some(())
    }

    fn scalar(&mut self) -> Option<()> {
        match self.rest.first()? {
            b'n' => self.rest = self.rest.strip_prefix(b"null")?,
            b'f' => self.rest = self.rest.strip_prefix(b"false")?,
            b't' => self.rest = self.rest.strip_prefix(b"true")?,
            b'"' => {
                self.string()?;
            }
            _ => {
                self.take(b'-');
                if !self.take(b'0') {
                    self.digits()?;
                }
                if self.take(b'.') {
                    self.digits()?;
                }
                if self.take(b'e') || self.take(b'E') {
                    if !self.take(b'+') {
                        self.take(b'-');
                    }
                    self.digits()?;
                }
            }
        }
        Some(())
    }

    fn value(&mut self, kind: Context, depth: u8) -> Option<()> {
        use Context::*;
        if depth > 32 {
            return None;
        }
        self.skip_space();
        let start = self.bytes - self.rest.len();
        let close = match self.rest.first()? {
            b'{' => b'}',
            b'[' => b']',
            _ => return self.scalar(),
        };
        self.rest = &self.rest[1..];
        self.skip_space();
        // Empty arrays must remain empty, even when padded with whitespace.
        if self.take(close) {
            return Some(());
        }
        loop {
            let next = if close == b'}' {
                let field = self.string()?;
                self.skip_space();
                if !self.take(b':') {
                    return None;
                }
                match (kind, field) {
                    (Chapter, b"pages") => Pages,
                    (Page, b"blocks") => Blocks,
                    _ => Other,
                }
            } else if matches!(kind, Pages) {
                Page
            } else {
                Other
            };
            self.value(next, depth + 1)?;
            self.skip_space();
            if self.take(close) {
                break;
            }
            if !self.take(b',') {
                return None;
            }
            self.skip_space();
        }
        let end = self.bytes - self.rest.len();
        if close == b']' && matches!(kind, Blocks) && end - start >= 128 {
            self.spans
                .get_mut(self.used..self.used + 2)?
                .copy_from_slice(&[start as u32, end as u32]);
            self.used += 2;
        }
        Some(())
    }
}

/// Fills pairs of half-open offsets of non-empty direct pages[i].blocks arrays.
/// Returns the number of initialized *slots*. On None ignore the entire output.
/// A spelling like "bl\u006fcks" is left in the original JSON for JS to read.
pub fn chapter_block_ranges(data: &[u8], spans: &mut [u32]) -> Option<usize> {
    if data.len() > 96 * 1024 * 1024 {
        return None;
    }
    std::str::from_utf8(data).ok()?;
    let mut index = Scanner {
        bytes: data.len(),
        rest: data,
        spans,
        used: 0,
    };
    index.value(Context::Chapter, 0)?;
    index.skip_space();
    index.rest.is_empty().then_some(index.used)
}

#[cfg(test)]
mod tests {
    use super::chapter_block_ranges;

    fn document(value: &str) -> String {
        format!(
            r#"{{"pages":[{{"blocks":["{}",{}]}}]}}"#,
            "글".repeat(70),
            value
        )
    }

    #[test]
    fn indexes_only_non_empty_page_payloads_without_widening_the_schema() {
        let large = format!(
            r#"["data:image/png;base64,{}","}}]\\\"","夢","\\","\uD800",1.05e-02,-0,true,false,null]"#,
            "A".repeat(512)
        );
        let padded = format!("[{}]", " \t\n\r".repeat(50));
        let source = format!(
            r#"{{
          "blocks":{large},
          "pages":[
            {{"blocks":{padded}}},
            {{"meta":{{"blocks":{large}}},"blocks":{large}}},
            {{"bl\u006fcks":{large}}},
            {{"blocks":[42]}},
            {{"blocks":{large},"blocks":null}}
          ],
          "data":{{"pages":[{{"blocks":{large}}}]}}
        }}"#
        );
        let mut out = [0; 4];
        assert_eq!(chapter_block_ranges(source.as_bytes(), &mut out), Some(4));
        let expected = source
            .match_indices(&large)
            .map(|(i, _)| i)
            .collect::<Vec<_>>();
        for (i, start) in [expected[2], expected[4]].into_iter().enumerate() {
            assert_eq!(
                out[2 * i..2 * i + 2],
                [start as u32, (start + large.len()) as u32]
            );
        }
        assert!(chapter_block_ranges(source.as_bytes(), &mut out[..2]).is_none());
        assert_eq!(
            chapter_block_ranges(br#"{"pages":[{"blocks":[]}]}"#, &mut out),
            Some(0)
        );
    }

    #[test]
    fn refuses_malformed_data_around_or_inside_ranges() {
        let mut spans = [0; 8];
        for value in [
            "",
            "00",
            "0.",
            "-",
            "+.2",
            "1e",
            "1e--3",
            "[1,]",
            "[,1]",
            "[0 1]",
            "null false",
            r#"{"ok":true,}"#,
            r#"{"ok"true}"#,
            r#""\x41""#,
            r#""\u12gc""#,
            r#""\""#,
            "\"bad\n\"",
            "Infinity",
            "NaN",
            "true/*ok*/",
        ] {
            assert!(
                chapter_block_ranges(document(value).as_bytes(), &mut spans).is_none(),
                "{value}"
            );
        }
        let valid = document("0");
        let malformed = format!("{valid}x");
        assert!(chapter_block_ranges(malformed.as_bytes(), &mut spans).is_none());
        let mut bytes = valid.into_bytes();
        bytes[32] = 0xff;
        assert!(chapter_block_ranges(&bytes, &mut spans).is_none());
        let deep = format!("{}0{}", "[".repeat(100), "]".repeat(100));
        assert!(chapter_block_ranges(document(&deep).as_bytes(), &mut spans).is_none());
    }
}
