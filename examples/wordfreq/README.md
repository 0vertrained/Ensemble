# wordfreq

How often each word appears in a piece of text.

```rust
let text = "The cat sat on the mat. The end.";
wordfreq::words(text);   // ["the", "cat", "sat", "on", "the", "mat", "the", "end"]
wordfreq::counts(text);  // {"the": 3, "cat": 1, ...}
wordfreq::top(text, 2);  // [("the", 3), ...]
```

A word is a run of letters and digits, compared without regard to case.

Run the tests with `cargo test --offline`. It has no dependencies.
