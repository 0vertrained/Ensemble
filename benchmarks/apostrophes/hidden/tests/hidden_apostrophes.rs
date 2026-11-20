use wordfreq::{counts, top, words};

#[test]
fn an_apostrophe_between_letters_keeps_the_word_whole() {
    assert_eq!(words("Don't stop at six o'clock"), vec!["don't", "stop", "at", "six", "o'clock"]);
    assert_eq!(words("rock'n'roll"), vec!["rock'n'roll"]);
}

#[test]
fn an_apostrophe_at_either_end_is_not_part_of_the_word() {
    assert_eq!(words("'hello' said the dogs' owner"), vec!["hello", "said", "the", "dogs", "owner"]);
    assert_eq!(words("'' ' it's '"), vec!["it's"]);
}

#[test]
fn the_curly_apostrophe_counts_as_the_straight_one() {
    assert_eq!(words("don\u{2019}t"), vec!["don't"]);
    assert_eq!(counts("Don't don\u{2019}t DON'T").get("don't"), Some(&3));
    assert_eq!(top("it\u{2019}s it's its", 1), vec![("it's".to_string(), 2)]);
}

#[test]
fn hyphens_still_separate_words() {
    assert_eq!(words("well-known rock'n'roll-band"), vec!["well", "known", "rock'n'roll", "band"]);
}
