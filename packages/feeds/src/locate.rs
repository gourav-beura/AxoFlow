//! Finds the line of a value in a JSON text, by its path. The text is the person's own file, so the line is the
//! line they can open. Only the shape the criteria file needs is read: objects, arrays, strings and literals.

/// One step of a path: an object key or an array index.
pub(crate) enum Step<'a> {
    Key(&'a str),
    Index(usize),
}

/// The line (counted from 1) where the value at `steps` starts, or `None` when the path is not in the text.
pub(crate) fn line_of(text: &str, steps: &[Step<'_>]) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut pos = skip_ws(bytes, 0);
    for step in steps {
        pos = descend(bytes, pos, step)?;
    }
    Some(1 + bytes[..pos].iter().filter(|&&b| b == b'\n').count())
}

/// The start of the child at `step` of the value that starts at `pos`.
fn descend(bytes: &[u8], pos: usize, step: &Step<'_>) -> Option<usize> {
    match step {
        Step::Key(key) => {
            if bytes.get(pos) != Some(&b'{') {
                return None;
            }
            // A key written twice takes its last value, as the JSON reader does, so the scan goes to the end of
            // the object and keeps the last match.
            let mut found = None;
            let mut i = skip_ws(bytes, pos + 1);
            loop {
                if bytes.get(i) == Some(&b'}') {
                    return found;
                }
                let (name, after_name) = read_string(bytes, i)?;
                let colon = skip_ws(bytes, after_name);
                if bytes.get(colon) != Some(&b':') {
                    return None;
                }
                let value = skip_ws(bytes, colon + 1);
                if name == key.as_bytes() {
                    found = Some(value);
                }
                let end = skip_value(bytes, value)?;
                let next = skip_ws(bytes, end);
                match bytes.get(next) {
                    Some(b'}') => return found,
                    Some(b',') => i = skip_ws(bytes, next + 1),
                    _ => return None,
                }
            }
        }
        Step::Index(index) => {
            if bytes.get(pos) != Some(&b'[') {
                return None;
            }
            let mut i = skip_ws(bytes, pos + 1);
            for _ in 0..*index {
                let end = skip_value(bytes, i)?;
                let next = skip_ws(bytes, end);
                if bytes.get(next) != Some(&b',') {
                    return None;
                }
                i = skip_ws(bytes, next + 1);
            }
            if bytes.get(i) == Some(&b']') {
                return None;
            }
            Some(i)
        }
    }
}

fn skip_ws(bytes: &[u8], mut i: usize) -> usize {
    while matches!(bytes.get(i), Some(b' ' | b'\t' | b'\r' | b'\n')) {
        i += 1;
    }
    i
}

/// The raw bytes of the string that starts at `i`, and the index after its closing quote.
fn read_string(bytes: &[u8], i: usize) -> Option<(&[u8], usize)> {
    if bytes.get(i) != Some(&b'"') {
        return None;
    }
    let mut j = i + 1;
    while j < bytes.len() {
        match bytes[j] {
            b'\\' => j += 2,
            b'"' => return Some((&bytes[i + 1..j], j + 1)),
            _ => j += 1,
        }
    }
    None
}

/// The index just after the value that starts at `i`.
fn skip_value(bytes: &[u8], i: usize) -> Option<usize> {
    match bytes.get(i)? {
        b'"' => read_string(bytes, i).map(|(_, end)| end),
        b'{' | b'[' => {
            let mut depth = 0usize;
            let mut j = i;
            while j < bytes.len() {
                match bytes[j] {
                    b'"' => {
                        j = read_string(bytes, j)?.1;
                        continue;
                    }
                    b'{' | b'[' => depth += 1,
                    b'}' | b']' => {
                        depth -= 1;
                        if depth == 0 {
                            return Some(j + 1);
                        }
                    }
                    _ => {}
                }
                j += 1;
            }
            None
        }
        _ => {
            let mut j = i;
            while j < bytes.len()
                && !matches!(bytes[j], b',' | b'}' | b']' | b' ' | b'\t' | b'\r' | b'\n')
            {
                j += 1;
            }
            Some(j)
        }
    }
}
