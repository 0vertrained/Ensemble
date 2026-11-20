use wordfreq::{counts, words};

#[test]
fn a_number_alone_is_not_a_word() {
    assert_eq!(words("In 2026 we played 42 songs"), vec!["in", "we", "played", "songs"]);
    assert_eq!(counts("1 2 3 1 2 1").len(), 0);
}

#[test]
fn a_word_with_letters_and_digits_is_kept() {
    assert_eq!(words("an mp3 of 3am, and 1984"), vec!["an", "mp3", "of", "3am", "and"]);
}
