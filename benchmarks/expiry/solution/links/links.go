// Package links keeps web addresses under short codes.
package links

import (
	"errors"
	"net/url"
	"strings"
	"sync"
	"time"
)

var (
	// ErrBadURL is what Add says of anything that is not an http or https address with a host.
	ErrBadURL = errors.New("not a web address")
	// ErrNotFound is what Resolve says of a code the store does not hold.
	ErrNotFound = errors.New("no such link")
	// ErrBadTTL is what AddFor says of a lifetime of zero or less.
	ErrBadTTL = errors.New("a link's lifetime must be more than zero")
	// ErrExpired is what Resolve says of a link whose time is up.
	ErrExpired = errors.New("the link has expired")
)

const alphabet = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"

type link struct {
	address string
	until   time.Time // zero for a link that never expires
}

// Store holds links. It is safe to use from more than one goroutine.
type Store struct {
	mu    sync.Mutex
	last  int
	links map[string]link
	now   func() time.Time
}

// NewStore makes an empty store on the real clock.
func NewStore() *Store {
	return NewStoreWithClock(time.Now)
}

// NewStoreWithClock makes an empty store that reads the time from now.
func NewStoreWithClock(now func() time.Time) *Store {
	return &Store{links: map[string]link{}, now: now}
}

// Add keeps a web address and gives back the code it can be reached by. The link never expires.
func (s *Store) Add(raw string) (string, error) {
	return s.add(raw, time.Time{})
}

// AddFor keeps a web address for ttl, and gives back the code it can be reached by until then.
func (s *Store) AddFor(raw string, ttl time.Duration) (string, error) {
	if ttl <= 0 {
		return "", ErrBadTTL
	}
	return s.add(raw, s.now().Add(ttl))
}

func (s *Store) add(raw string, until time.Time) (string, error) {
	address, err := parse(raw)
	if err != nil {
		return "", err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.last++
	code := encode(s.last)
	s.links[code] = link{address: address, until: until}
	return code, nil
}

func (l link) expired(now time.Time) bool {
	return !l.until.IsZero() && now.After(l.until)
}

// Resolve gives back the address a code leads to.
func (s *Store) Resolve(code string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	found, ok := s.links[code]
	if !ok {
		return "", ErrNotFound
	}
	if found.expired(s.now()) {
		return "", ErrExpired
	}
	return found.address, nil
}

// Purge removes every link whose time is up, and says how many it removed.
func (s *Store) Purge() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	removed := 0
	for code, found := range s.links {
		if found.expired(now) {
			delete(s.links, code)
			removed++
		}
	}
	return removed
}

// Len is how many links the store holds, expired ones included until they are purged.
func (s *Store) Len() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.links)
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
