// Reads and clears TeXeria's global recents list (~/.texeria.json) without extra crates.
use std::{env, fs, path::PathBuf};

fn recents_path() -> Option<PathBuf> {
    let home = env::var("HOME").ok()?;
    Some(PathBuf::from(home).join(".texeria.json"))
}

/// Extract the `"recents": [ ... ]` string array from ~/.texeria.json.
pub fn load_recents() -> Vec<String> {
    let Some(path) = recents_path() else {
        return Vec::new();
    };
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    let Some(key_idx) = raw.find("\"recents\"") else {
        return Vec::new();
    };
    let rest = &raw[key_idx + "\"recents\"".len()..];
    let Some(open_idx) = rest.find('[') else {
        return Vec::new();
    };
    let bytes = rest[open_idx + 1..].as_bytes();
    let mut out = Vec::new();
    let mut i = 0;

    while i < bytes.len() {
        match bytes[i] {
            b']' => break,
            b'"' => {
                i += 1;
                let mut s = String::new();
                while i < bytes.len() {
                    if bytes[i] == b'\\' && i + 1 < bytes.len() {
                        i += 1;
                        match bytes[i] {
                            b'"' => s.push('"'),
                            b'\\' => s.push('\\'),
                            b'/' => s.push('/'),
                            b'n' => s.push('\n'),
                            b'r' => s.push('\r'),
                            b't' => s.push('\t'),
                            other => s.push(other as char),
                        }
                        i += 1;
                    } else if bytes[i] == b'"' {
                        i += 1;
                        break;
                    } else {
                        // Preserve UTF-8 sequences properly.
                        let ch = rest[open_idx + 1 + i..].chars().next().unwrap();
                        s.push(ch);
                        i += ch.len_utf8();
                    }
                }
                if !s.is_empty() && PathBuf::from(&s).exists() {
                    out.push(s);
                }
            }
            _ => i += 1,
        }
    }
    out
}

pub fn clear_recents() {
    if let Some(path) = recents_path() {
        let _ = fs::write(path, "{\n  \"recents\": []\n}\n");
    }
}
