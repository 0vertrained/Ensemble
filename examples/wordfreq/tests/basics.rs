use wordfreq::{counts, top, words};

#[test]
fn words_are_runs_of_letters_lowercased() {
    assert_eq!(words("The cat, the HAT!"), vec!["the", "cat", "the", "hat"]);
    assert_eq!(words("  \n\t "), Vec::<String>::new());
    assert_eq!(words("well-known self-made"), vec!["well", "known", "self", "made"]);
}

#[test]
fn letters_beyond_ascii_are_letters() {
    assert_eq!(words("Café crème, ÉTÉ"), vec!["café", "crème", "été"]);
}

#[test]
fn counts_each_word() {
    let found = counts("a b a c a b");
    assert_eq!(found.get("a"), Some(&3));
    assert_eq!(found.get("b"), Some(&2));
    assert_eq!(found.get("c"), Some(&1));
    assert_eq!(found.len(), 3);
}

#[test]
fn top_puts_the_most_frequent_first() {
    let text = "red red red green green blue";
    assert_eq!(top(text, 2), vec![("red".to_string(), 3), ("green".to_string(), 2)]);
    assert_eq!(top(text, 10).len(), 3);
    assert_eq!(top("", 3), Vec::<(String, usize)>::new());
}
