//! How often each word appears in a piece of text.

use std::collections::HashMap;

/// The words of a text, in the order they appear: runs of letters and digits, lowercased.
pub fn words(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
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

/// The `n` words that appear most often, the most frequent first, each with how often it appears.
pub fn top(text: &str, n: usize) -> Vec<(String, usize)> {
    let mut all: Vec<(String, usize)> = counts(text).into_iter().collect();
    all.sort_by(|a, b| b.1.cmp(&a.1));
    all.truncate(n);
    all
}
