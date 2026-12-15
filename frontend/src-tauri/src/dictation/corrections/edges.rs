//! Word-edge helpers from Utter (src-tauri/src/history/edit.rs and store/dictionary.rs at e745298),
//! MIT License, Copyright (c) 2026 Stroiko.

/// Longest word the dictionary takes.
pub const MAX_WORD_LEN: usize = 60;

/// Punctuation that can open a word but isn't part of it. Symbols like `.` `#` `+` are left alone so
/// ".NET", "C#" and "C++" survive.
fn is_leading_punct(c: char) -> bool {
    matches!(c, '"' | '\'' | '(' | '[' | '{' | '“' | '‘')
}

/// Punctuation that can close a word but isn't part of it (sentence marks, closing quotes).
fn is_trailing_punct(c: char) -> bool {
    matches!(c, '.' | ',' | ';' | ':' | '!' | '?' | '"' | '\'' | ')' | ']' | '}' | '”' | '’')
}

pub(crate) fn strip_edges(s: &str) -> &str {
    s.trim_start_matches(is_leading_punct).trim_end_matches(is_trailing_punct)
}
