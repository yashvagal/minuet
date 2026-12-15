//! Word boosting for Parakeet's greedy decoder.
//!
//! The user's dictionary words (and the names on the meeting's invite) become an Aho-Corasick automaton
//! over token ids. On every step where the model itself decides to write a token (not blank), the
//! non-blank logits are re-ranked: a token that continues a word already begun earns a bonus, a token that
//! breaks it gives back what the unfinished word earned. The first token of a word earns nothing, so a
//! short, common word start is never rewritten; the model has to begin the word on its own and the bonus
//! helps it finish ("Ven" + "trium" instead of "Ven" + "triloquist").
//!
//! The automaton (`PhraseBoost`) is ported from transcribe.cpp's `transcribe-phrase-boost.cpp`
//! (MIT, Copyright (c) 2026 The transcribe.cpp authors), the method NeMo and icefall call phrase boosting
//! with a boosting tree. The tokenizer here is Minuet's own: the model ships `vocab.txt` without the
//! SentencePiece merge scores, so each word is added under every near-shortest way to spell it in the
//! model's tokens, which covers the split the model actually writes.

use std::collections::{HashMap, VecDeque};

/// Bonus per matched token after a word's first, in logit units. transcribe.cpp ships 3.0 and measured
/// +0.05 percentage points of WER on FLEURS with 60 terms, so ordinary speech is barely touched.
pub const DEFAULT_SCORE: f32 = 3.0;
/// Most words the decoder is biased toward at once.
pub const MAX_TERMS: usize = 400;
/// Most spellings in tokens kept per word variant.
const MAX_SPELLINGS: usize = 12;

#[derive(Debug, Clone, Copy)]
struct Edge {
    token: i32,
    target: usize,
    delta: f32,
}

#[derive(Debug, Clone, Default)]
struct Node {
    /// Sorted by token.
    children: Vec<(i32, usize)>,
    fail: usize,
    /// Bonus a partial match to here has collected.
    earned: f32,
    /// Part of `earned` that completed words keep.
    locked: f32,
}

#[derive(Debug, Clone, Default)]
pub struct PhraseBoost {
    nodes: Vec<Node>,
    /// Per state, sorted by token.
    edges: Vec<Vec<Edge>>,
}

pub const ROOT: usize = 0;

impl PhraseBoost {
    pub fn is_empty(&self) -> bool {
        self.nodes.len() <= 1
    }

    fn child(&self, state: usize, token: i32) -> Option<usize> {
        let c = &self.nodes[state].children;
        c.binary_search_by_key(&token, |p| p.0).ok().map(|i| c[i].1)
    }

    /// Builds the automaton from token-id phrases. Empty phrases are ignored; duplicates merge.
    pub fn build(phrases: &[Vec<i32>], score: f32) -> Self {
        let mut b = PhraseBoost { nodes: vec![Node::default()], edges: Vec::new() };
        let mut end = vec![false];

        for phrase in phrases.iter().filter(|p| !p.is_empty()) {
            let mut state = ROOT;
            for &token in phrase {
                let next = match b.child(state, token) {
                    Some(n) => n,
                    None => {
                        let n = b.nodes.len();
                        let earned = b.nodes[state].earned + if state == ROOT { 0.0 } else { score };
                        b.nodes.push(Node { earned, ..Node::default() });
                        end.push(false);
                        let c = &mut b.nodes[state].children;
                        let at = c.partition_point(|p| p.0 < token);
                        c.insert(at, (token, n));
                        n
                    }
                };
                state = next;
            }
            end[state] = true;
        }

        // Failure links and kept bonuses, breadth first so a node's parent and failure target come first.
        let mut queue = VecDeque::new();
        let root_children = b.nodes[ROOT].children.clone();
        for (_, c) in root_children {
            b.nodes[c].fail = ROOT;
            b.nodes[c].locked = if end[c] { b.nodes[c].earned } else { 0.0 };
            queue.push_back(c);
        }
        while let Some(u) = queue.pop_front() {
            let children = b.nodes[u].children.clone();
            for (token, v) in children {
                let mut f = b.nodes[u].fail;
                while f != ROOT && b.child(f, token).is_none() {
                    f = b.nodes[f].fail;
                }
                let target = b.child(f, token);
                b.nodes[v].fail = match target {
                    Some(t) if t != v => t,
                    _ => ROOT,
                };
                b.nodes[v].locked = if end[v] { b.nodes[v].earned } else { b.nodes[u].locked };
                queue.push_back(v);
            }
        }

        // Every transition out of every state, resolved through the failure chain once. Deepest match wins.
        b.edges = vec![Vec::new(); b.nodes.len()];
        for s in 0..b.nodes.len() {
            let mut out: Vec<Edge> = Vec::new();
            let mut f = s;
            loop {
                for &(token, target) in &b.nodes[f].children {
                    let at = out.partition_point(|e| e.token < token);
                    if at < out.len() && out[at].token == token {
                        continue;
                    }
                    // Extending keeps everything earned; falling back gives back the unfinished part and keeps
                    // completed words; the suffix that still matches is earned again.
                    let extends = f == s;
                    let delta = b.nodes[target].earned - b.nodes[s].earned + if extends { 0.0 } else { b.nodes[s].locked };
                    out.insert(at, Edge { token, target, delta });
                }
                if f == ROOT {
                    break;
                }
                f = b.nodes[f].fail;
            }
            b.edges[s] = out;
        }
        b
    }

    /// The state after writing `token` from `state`.
    pub fn next(&self, state: usize, token: i32) -> usize {
        let out = &self.edges[state];
        match out.binary_search_by_key(&token, |e| e.token) {
            Ok(i) => out[i].target,
            Err(_) => ROOT,
        }
    }

    /// Adds to `logits` the bonus each non-blank token would earn from `state`.
    pub fn apply(&self, state: usize, logits: &mut [f32], blank: i32) {
        let from = &self.nodes[state];
        let base = from.locked - from.earned;
        if base != 0.0 {
            for (t, l) in logits.iter_mut().enumerate() {
                if t as i32 != blank {
                    *l += base;
                }
            }
        }
        for e in &self.edges[state] {
            if e.token >= 0 && (e.token as usize) < logits.len() && e.token != blank {
                logits[e.token as usize] += e.delta - base;
            }
        }
    }
}

/// Index of the largest value; ties keep the first.
pub fn argmax(values: &[f32]) -> usize {
    let mut best = 0;
    for (i, v) in values.iter().enumerate() {
        if *v > values[best] {
            best = i;
        }
    }
    best
}

/// The model decides blank vs. a token on its own; only when it writes something are the non-blank tokens
/// re-ranked toward the boosted words. So boosting can change which word is written, never whether one is.
pub fn biased_argmax(logits: &[f32], blank: i32, boost: Option<&PhraseBoost>, state: usize, scratch: &mut Vec<f32>) -> i32 {
    let unbiased = argmax(logits) as i32;
    let boost = match boost {
        Some(b) if !b.is_empty() && unbiased != blank => b,
        _ => return unbiased,
    };
    scratch.clear();
    scratch.extend_from_slice(logits);
    boost.apply(state, scratch, blank);
    if blank >= 0 && (blank as usize) < scratch.len() {
        scratch[blank as usize] = f32::NEG_INFINITY;
    }
    argmax(scratch) as i32
}

/// Maps the model's token texts (with the word-start mark already turned into a space) to ids.
pub struct TokenTable {
    by_text: HashMap<String, i32>,
    longest: usize,
}

impl TokenTable {
    pub fn new(vocab: &[String], blank: i32) -> Self {
        let mut by_text = HashMap::new();
        let mut longest = 0;
        for (id, text) in vocab.iter().enumerate() {
            let id = id as i32;
            if id == blank || text.is_empty() || (text.starts_with('<') && text.ends_with('>')) {
                continue;
            }
            longest = longest.max(text.len());
            by_text.entry(text.clone()).or_insert(id);
        }
        TokenTable { by_text, longest }
    }

    /// Every near-shortest way to write `text` in the model's tokens (shortest count and one more), most
    /// `MAX_SPELLINGS`. Empty when some character can't be written at all.
    pub fn spellings(&self, text: &str) -> Vec<Vec<i32>> {
        let bytes = text.len();
        if bytes == 0 || bytes > 200 {
            return Vec::new();
        }
        // pieces[i] = (end, id) for every token that matches text[i..end].
        let mut pieces: Vec<Vec<(usize, i32)>> = vec![Vec::new(); bytes];
        for i in 0..bytes {
            if !text.is_char_boundary(i) {
                continue;
            }
            for len in 1..=self.longest.min(bytes - i) {
                let end = i + len;
                if !text.is_char_boundary(end) {
                    continue;
                }
                if let Some(&id) = self.by_text.get(&text[i..end]) {
                    pieces[i].push((end, id));
                }
            }
        }
        // fewest[i] = fewest tokens to write text[i..].
        const NONE: usize = usize::MAX;
        let mut fewest = vec![NONE; bytes + 1];
        fewest[bytes] = 0;
        for i in (0..bytes).rev() {
            for &(end, _) in &pieces[i] {
                if fewest[end] != NONE {
                    fewest[i] = fewest[i].min(fewest[end] + 1);
                }
            }
        }
        if fewest[0] == NONE {
            return Vec::new();
        }
        let limit = fewest[0] + 1;
        let mut out = Vec::new();
        let mut path = Vec::new();
        fn walk(i: usize, limit: usize, pieces: &[Vec<(usize, i32)>], fewest: &[usize], path: &mut Vec<i32>, out: &mut Vec<Vec<i32>>) {
            if out.len() >= MAX_SPELLINGS {
                return;
            }
            if i == pieces.len() {
                out.push(path.clone());
                return;
            }
            // Longer pieces first, so the shortest spellings are found before the cap.
            for &(end, id) in pieces[i].iter().rev() {
                if fewest[end] == usize::MAX || path.len() + 1 + fewest[end] > limit {
                    continue;
                }
                path.push(id);
                walk(end, limit, pieces, fewest, path, out);
                path.pop();
            }
        }
        walk(0, limit, &pieces, &fewest, &mut path, &mut out);
        out
    }
}

/// `term` with the case of its first letter flipped ("Postgres" -> "postgres"), since a word mid-sentence
/// and at the start of one are written differently. None when it doesn't start with a letter.
fn flip_first_letter(term: &str) -> Option<String> {
    let mut chars = term.chars();
    let first = chars.next()?;
    if !first.is_alphabetic() {
        return None;
    }
    let flipped: String = if first.is_uppercase() { first.to_lowercase().collect() } else { first.to_uppercase().collect() };
    if flipped == first.to_string() {
        return None;
    }
    Some(flipped + chars.as_str())
}

/// Words worth boosting: trimmed, 2-40 characters, at least one letter, no duplicates (ignoring case),
/// at most `MAX_TERMS`, in the order given (so the caller puts the most important first).
pub fn clean_terms<I: IntoIterator<Item = String>>(terms: I) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for t in terms {
        let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
        let n = t.chars().count();
        if !(2..=40).contains(&n) || !t.chars().any(|c| c.is_alphabetic()) {
            continue;
        }
        if seen.insert(t.to_lowercase()) {
            out.push(t);
            if out.len() >= MAX_TERMS {
                break;
            }
        }
    }
    out
}

/// The automaton for `terms`, each written as a new word (" Term") with and without its first letter's
/// case flipped, under every near-shortest spelling in the model's tokens.
pub fn build_for_terms(terms: &[String], table: &TokenTable, score: f32) -> PhraseBoost {
    let mut phrases = Vec::new();
    for term in terms {
        let mut variants = vec![term.clone()];
        if let Some(f) = flip_first_letter(term) {
            variants.push(f);
        }
        for v in variants {
            phrases.extend(table.spellings(&format!(" {v}")));
        }
    }
    PhraseBoost::build(&phrases, score)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vocab(words: &[&str]) -> Vec<String> {
        words.iter().map(|w| w.to_string()).collect()
    }

    #[test]
    fn extends_earn_and_first_token_earns_nothing() {
        // phrase a b c
        let b = PhraseBoost::build(&[vec![1, 2, 3]], 3.0);
        let mut logits = vec![0.0; 5];
        b.apply(ROOT, &mut logits, 0);
        assert_eq!(logits[1], 0.0, "first token gets no bonus");
        let s1 = b.next(ROOT, 1);
        let mut logits = vec![0.0; 5];
        b.apply(s1, &mut logits, 0);
        assert_eq!(logits[2], 3.0);
        assert_eq!(logits[0], 0.0, "blank never moves");
        let s2 = b.next(s1, 2);
        let mut logits = vec![0.0; 5];
        b.apply(s2, &mut logits, 0);
        assert_eq!(logits[3], 3.0);
        // Breaking the match after earning 3.0 gives it back.
        assert_eq!(logits[4], -3.0);
    }

    #[test]
    fn completed_word_keeps_its_bonus() {
        let b = PhraseBoost::build(&[vec![1, 2]], 3.0);
        let s = b.next(b.next(ROOT, 1), 2);
        let mut logits = vec![0.0; 5];
        b.apply(s, &mut logits, 0);
        assert_eq!(logits[4], 0.0, "a finished word is not taken back");
    }

    #[test]
    fn blank_decision_is_the_models() {
        let b = PhraseBoost::build(&[vec![1, 2]], 3.0);
        let s = b.next(ROOT, 1);
        let mut scratch = Vec::new();
        // Model prefers blank: stays blank even though token 2 would earn a bonus.
        let logits = [5.0, 0.0, 4.0, 0.0];
        assert_eq!(biased_argmax(&logits, 0, Some(&b), s, &mut scratch), 0);
        // Model writes token 3 narrowly over 2: the bonus tips it to 2.
        let logits = [0.0, 0.0, 4.0, 5.0];
        assert_eq!(biased_argmax(&logits, 0, Some(&b), s, &mut scratch), 2);
        // Without boosting nothing changes.
        assert_eq!(biased_argmax(&logits, 0, None, s, &mut scratch), 3);
    }

    #[test]
    fn spellings_cover_shortest_and_one_more() {
        let v = vocab(&["<unk>", " Ven", "tri", "um", "trium", " V", "en", "<blk>"]);
        let t = TokenTable::new(&v, 7);
        let s = t.spellings(" Ventrium");
        assert!(s.contains(&vec![1, 4]), "shortest: Ven+trium");
        assert!(s.contains(&vec![1, 2, 3]), "one more: Ven+tri+um");
        assert!(s.contains(&vec![5, 6, 4]), "one more: V+en+trium");
        assert!(!s.iter().any(|p| p.len() > 3));
        assert!(t.spellings(" Zz").is_empty(), "letters the model can't write");
    }

    #[test]
    fn terms_are_cleaned() {
        let t = clean_terms(vec!["  Gokul ".into(), "gokul".into(), "x".into(), "123".into(), "New   York".into()]);
        assert_eq!(t, vec!["Gokul".to_string(), "New York".to_string()]);
        assert_eq!(flip_first_letter("Postgres").as_deref(), Some("postgres"));
        assert_eq!(flip_first_letter("iPhone").as_deref(), Some("IPhone"));
        assert_eq!(flip_first_letter("3M"), None);
    }

    #[test]
    fn builds_both_cases() {
        let v = vocab(&["<blk>", " Go", " go", "kul"]);
        let t = TokenTable::new(&v, 0);
        let b = build_for_terms(&["Gokul".to_string()], &t, 3.0);
        let s = b.next(ROOT, 2);
        let mut logits = vec![0.0; 4];
        b.apply(s, &mut logits, 0);
        assert_eq!(logits[3], 3.0, "lower-case start continues too");
    }
}
