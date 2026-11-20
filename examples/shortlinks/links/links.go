// Package links keeps web addresses under short codes.
package links

import (
	"errors"
	"net/url"
	"strings"
	"sync"
)

var (
	// ErrBadURL is what Add says of anything that is not an http or https address with a host.
	ErrBadURL = errors.New("not a web address")
	// ErrNotFound is what Resolve says of a code the store does not hold.
	ErrNotFound = errors.New("no such link")
)

const alphabet = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"

// Store holds links. It is safe to use from more than one goroutine.
type Store struct {
	mu   sync.Mutex
	last int
	urls map[string]string
}

// NewStore makes an empty store.
func NewStore() *Store {
	return &Store{urls: map[string]string{}}
}

// Add keeps a web address and gives back the code it can be reached by.
func (s *Store) Add(raw string) (string, error) {
	address, err := parse(raw)
	if err != nil {
		return "", err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.last++
	code := encode(s.last)
	s.urls[code] = address
	return code, nil
}

// Resolve gives back the address a code leads to.
func (s *Store) Resolve(code string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	address, ok := s.urls[code]
	if !ok {
		return "", ErrNotFound
	}
	return address, nil
}

// Len is how many links the store holds.
func (s *Store) Len() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.urls)
}

func parse(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return "", ErrBadURL
	}
	return u.String(), nil
}

// encode writes a number in base 62.
func encode(n int) string {
	if n == 0 {
		return "0"
	}
	var digits []byte
	for ; n > 0; n /= len(alphabet) {
		digits = append([]byte{alphabet[n%len(alphabet)]}, digits...)
	}
	return string(digits)
}
