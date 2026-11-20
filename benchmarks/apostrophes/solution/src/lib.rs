//! How often each word appears in a piece of text.

use std::collections::HashMap;

/// The words of a text, in the order they appear, lowercased. A word is a run of letters and digits, with an
/// apostrophe between two of them kept as part of it. A run of digits alone is a number, not a word.
pub fn words(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().map(|c| if c == '\u{2019}' { '\'' } else { c }).collect();
    let mut found = Vec::new();
    let mut word = String::new();
    for (at, &c) in chars.iter().enumerate() {
        let joins = c == '\''
            && !word.is_empty()
            && chars.get(at + 1).is_some_and(|next| next.is_alphanumeric());
        if c.is_alphanumeric() || joins {
            word.push(c);
        } else if !word.is_empty() {
            found.push(std::mem::take(&mut word));
        }
    }
    if !word.is_empty() {
        found.push(word);
    }
    found
        .into_iter()
        .filter(|word| !word.chars().all(|c| c.is_ascii_digit()))
        .map(|word| word.to_lowercase())
        .collect()
}

/// How many times each word appears.
pub fn counts(text: &str) -> HashMap<String, usize> {
    let mut counts = HashMap::new();
    for word in words(text) {
        *counts.entry(word).or_insert(0) += 1;
    }
    counts
}

/// The `n` words that appear most often, the most frequent first, each with how often it appears. Words that
/// appear as often are in alphabetical order.
pub fn top(text: &str, n: usize) -> Vec<(String, usize)> {
    let mut all: Vec<(String, usize)> = counts(text).into_iter().collect();
    all.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    all.truncate(n);
    all
}
