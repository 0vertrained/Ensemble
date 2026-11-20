use wordfreq::top;

fn pairs(list: &[(&str, usize)]) -> Vec<(String, usize)> {
    list.iter().map(|(word, n)| (word.to_string(), *n)).collect()
}

#[test]
fn ties_come_out_in_alphabetical_order() {
    assert_eq!(top("b a c a b c", 2), pairs(&[("a", 2), ("b", 2)]));
    let text = "kiwi fig plum date lime pear apple melon";
    for _ in 0..20 {
        assert_eq!(
            top(text, 8),
            pairs(&[("apple", 1), ("date", 1), ("fig", 1), ("kiwi", 1), ("lime", 1), ("melon", 1), ("pear", 1), ("plum", 1)])
        );
    }
}

#[test]
fn the_most_frequent_still_come_first() {
    let text = "zeta zeta zeta beta beta gamma alpha alpha delta";
    assert_eq!(top(text, 4), pairs(&[("zeta", 3), ("alpha", 2), ("beta", 2), ("delta", 1)]));
}
