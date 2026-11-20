# shortlinks

A store of short links: a web address goes in, a short code comes out, and the code leads back to the address.

```go
store := links.NewStore()
code, err := store.Add("https://example.com/a/long/path") // "1"
address, err := store.Resolve(code)                       // "https://example.com/a/long/path"
```

Codes are given out in order, written in base 62: 1, 2, … 9, a, … z, A, … Z, 10, 11, and so on. A code is never given out twice.

Run the tests with `go test ./...`. It uses the standard library only.
