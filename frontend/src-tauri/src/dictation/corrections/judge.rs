//! Which fixes are worth offering. Vendored from Utter (https://github.com/Stroiko/utter,
//! src-tauri/src/corrections/watcher.rs at e745298: should_verify, verified, judge and their helpers and tests),
//! MIT License, Copyright (c) 2026 Stroiko. The watch loop around them is Minuet's own (watch.rs).

use std::collections::HashSet;

use super::diff::Correction;
use super::sound::sounds_alike;

/// Worth checking? Not if the word is already in the dictionary or was declined this session.
pub fn should_verify(c: &Correction, dictionary: &[String], declined: &HashSet<String>) -> bool {
    let to = c.to.to_lowercase();
    !declined.contains(&to) && !dictionary.iter().any(|w| w.to_lowercase() == to)
}

/// Whole-word, case-sensitive occurrences of `word` in `text`. A possessive counts ("Logiwa's"
/// is an occurrence of "Logiwa").
fn count_word(text: &str, word: &str) -> usize {
    let is_word_char = |ch: char| ch.is_alphanumeric() || ch == '\'' || ch == '-';
    text.match_indices(word)
        .filter(|(i, m)| {
            let before = text[..*i].chars().next_back();
            let rest = &text[i + m.len()..];
            let rest = rest.strip_prefix("'s").or_else(|| rest.strip_prefix("’s")).unwrap_or(rest);
            let after = rest.chars().next();
            !before.is_some_and(is_word_char) && !after.is_some_and(is_word_char)
        })
        .count()
}

/// Did re-transcribing with the word boosted hear the new word *in place of* the old one? The new
/// word (with the user's casing) must appear more often than in the paste, and the old one less.
/// A style edit ("the" -> "a") fails: the audio still says "the".
pub fn verified(c: &Correction, pasted: &str, retranscribed: &str) -> bool {
    count_word(retranscribed, &c.to) > count_word(pasted, &c.to) && count_word(retranscribed, &c.from) < count_word(pasted, &c.from)
}

/// Offer the fix? Yes if the re-listen heard the new word. If it couldn't (the engine only boosts a
/// word the model has started writing), yes if the new word looks like a name or term and sounds
/// like the old one. Ordinary words never take that path: for a grammar fix ("is" -> "was") the
/// audio check fails because the audio really says "is". Returns why, for the log.
pub fn judge(c: &Correction, pasted: &str, retranscribed: &str) -> Option<&'static str> {
    if verified(c, pasted, retranscribed) {
        Some("heard in the audio")
    } else if looks_like_a_name(&c.to, starts_sentence(pasted, &c.from)) && sounds_alike(&c.from, &c.to) {
        Some("sounds alike")
    } else {
        None
    }
}

/// A name or term, not an ordinary word: a digit, a capital inside a word ("GitHub", "iPhone"), or a
/// capital first letter that isn't just because it starts a sentence.
fn looks_like_a_name(to: &str, at_sentence_start: bool) -> bool {
    to.split_whitespace().enumerate().any(|(i, w)| {
        let mut chars = w.chars();
        let first_upper = chars.next().is_some_and(char::is_uppercase);
        let inner_upper = chars.any(char::is_uppercase);
        w.chars().any(|c| c.is_ascii_digit()) || inner_upper || (first_upper && !(i == 0 && at_sentence_start))
    })
}

/// Does `word` first appear at the start of a sentence in `text`?
fn starts_sentence(text: &str, word: &str) -> bool {
    match text.find(word) {
        Some(i) => text[..i].trim_end().chars().next_back().is_none_or(|c| matches!(c, '.' | '!' | '?')),
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn c(to: &str) -> Correction {
        Correction { from: "reducibility".into(), to: to.into() }
    }

    #[test]
    fn should_verify_skips_known_and_declined_words() {
        let dict = vec!["Medusa".to_string()];
        let mut declined = HashSet::new();
        assert!(!should_verify(&c("medusa"), &dict, &declined), "already in the dictionary");
        assert!(should_verify(&c("Tauri"), &dict, &declined));
        declined.insert("tauri".to_string());
        assert!(!should_verify(&c("Tauri"), &dict, &declined), "declined this session");
    }

    const PASTED: &str = "Review the reducibility build.";

    #[test]
    fn verified_needs_whole_word_case_sensitive_match() {
        assert!(verified(&c("Medusa"), PASTED, "Review the Medusa build."));
        assert!(verified(&c("Medusa"), "reducibility, then ship.", "Medusa, then ship."));
        assert!(!verified(&c("Medusa"), PASTED, "Review the Medusas build."));
        assert!(!verified(&c("Medusa"), PASTED, "Review the medusa build."));
        assert!(!verified(&c("Medusa"), PASTED, "Review the reducibility build."));
        let cc = Correction { from: "cloud code".into(), to: "Claude Code".into() };
        assert!(verified(&cc, "Open cloud code now.", "Open Claude Code now."));
    }

    #[test]
    fn judge_falls_back_to_sounds_alike() {
        let tauri = Correction { from: "Atari".into(), to: "Tauri".into() };
        let pasted = "We are building it with Atari.";
        assert_eq!(judge(&tauri, pasted, pasted), Some("sounds alike"), "the engine can't re-hear it");
        assert_eq!(judge(&tauri, pasted, "We are building it with Tauri."), Some("heard in the audio"));
        let style = Correction { from: "big".into(), to: "large".into() };
        assert_eq!(judge(&style, "a big box", "a big box"), None);
    }

    #[test]
    fn grammar_and_spelling_fixes_are_never_offered_as_sounding_alike() {
        // The audio still says the original word, so only the fallback could let these through.
        let pairs = [
            ("is", "was"), ("has", "was"), ("this", "these"), ("that", "what"), ("then", "than"),
            ("their", "there"), ("were", "where"), ("to", "too"), ("of", "off"), ("your", "you're"),
            ("walk", "walked"), ("run", "running"), ("make", "makes"), ("user", "users"),
            ("big", "bigger"), ("want", "wanted"), ("send", "sent"), ("could", "would"),
            ("get", "got"), ("now", "new"), ("the", "they"), ("accept", "except"), ("form", "from"),
            ("not", "note"), ("one", "won"), ("for", "four"), ("will", "we'll"),
        ];
        for (from, to) in pairs {
            let c = Correction { from: from.into(), to: to.into() };
            let pasted = format!("so {from} it goes");
            assert_eq!(judge(&c, &pasted, &pasted), None, "{from} -> {to}");
        }
        // Capitalised only because it starts the sentence: still a grammar fix.
        let c = Correction { from: "Is".into(), to: "Was".into() };
        assert_eq!(judge(&c, "Is it done? Yes.", "Is it done? Yes."), None);
        let c = Correction { from: "Then".into(), to: "Than".into() };
        assert_eq!(judge(&c, "Done. Then more.", "Done. Then more."), None);
    }

    #[test]
    fn names_and_terms_still_get_the_fallback() {
        for (from, to, pasted) in [
            ("Atari", "Tauri", "We are building it with Atari."),
            ("Siaban", "Siobhan", "Ask Siaban about it."),
            ("type script", "TypeScript", "Written in type script now."),
            ("git hub", "GitHub", "Push it to git hub today."),
            ("Lagiwa's", "Logiwa's", "Check Lagiwa's API."),
        ] {
            let c = Correction { from: from.into(), to: to.into() };
            assert_eq!(judge(&c, pasted, pasted), Some("sounds alike"), "{from} -> {to}");
        }
    }

    #[test]
    fn verified_accepts_a_possessive_of_the_new_word() {
        let c = Correction { from: "Lodule's".into(), to: "Logiwa".into() };
        assert!(verified(&c, "Lodule's API layer, correct?", "It was Logiwa's API layer, correct?"));
        assert!(verified(&c, "Lodule's API layer.", "It was Logiwa’s API layer."));
        assert!(!verified(&c, "Lodule's API layer.", "It was Logiwasa API layer."));
    }

    #[test]
    fn verified_needs_the_new_word_to_replace_the_old_one() {
        // "the" -> "a" when "a" is already in the sentence: the audio still says "the".
        let a = Correction { from: "the".into(), to: "a".into() };
        assert!(!verified(&a, "put the box in a corner", "put the box in a corner"));
        // The boosted word shows up, but the old word is still heard too.
        assert!(!verified(&c("Medusa"), PASTED, "Review the reducibility Medusa build."));
    }
}
