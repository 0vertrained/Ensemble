package checks

import (
	"errors"
	"testing"
	"time"

	"example.com/shortlinks/links"
)

type clock struct{ at time.Time }

func (c *clock) now() time.Time        { return c.at }
func (c *clock) move(by time.Duration) { c.at = c.at.Add(by) }

func newClock() *clock { return &clock{at: time.Date(2026, 3, 4, 12, 0, 0, 0, time.UTC)} }

func TestLivesForItsTime(t *testing.T) {
	c := newClock()
	store := links.NewStoreWithClock(c.now)
	code, err := store.AddFor("https://example.com/sale", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if address, err := store.Resolve(code); err != nil || address != "https://example.com/sale" {
		t.Fatalf("at once: Resolve = %q, %v", address, err)
	}
	c.move(time.Hour)
	if address, err := store.Resolve(code); err != nil || address != "https://example.com/sale" {
		t.Fatalf("at the very moment its time runs out: Resolve = %q, %v, want it still live", address, err)
	}
	c.move(time.Nanosecond)
	if _, err := store.Resolve(code); !errors.Is(err, links.ErrExpired) {
		t.Fatalf("after its time: Resolve = %v, want ErrExpired", err)
	}
	if errors.Is(links.ErrExpired, links.ErrNotFound) {
		t.Fatal("ErrExpired must be told apart from ErrNotFound")
	}
	if _, err := store.Resolve("zzz"); !errors.Is(err, links.ErrNotFound) {
		t.Fatalf("a code never given out: Resolve = %v, want ErrNotFound", err)
	}
	if store.Len() != 1 {
		t.Fatalf("Len() = %d, want 1: an expired link is held until it is purged", store.Len())
	}
}

func TestForeverAndRefusals(t *testing.T) {
	c := newClock()
	store := links.NewStoreWithClock(c.now)
	forever, err := store.Add("https://example.com/home")
	if err != nil {
		t.Fatal(err)
	}
	c.move(24 * 365 * 100 * time.Hour)
	if address, err := store.Resolve(forever); err != nil || address != "https://example.com/home" {
		t.Fatalf("a link from Add, a century on: Resolve = %q, %v", address, err)
	}
	for _, ttl := range []time.Duration{0, -time.Second} {
		if code, err := store.AddFor("https://example.com/x", ttl); !errors.Is(err, links.ErrBadTTL) || code != "" {
			t.Errorf("AddFor with ttl %v = %q, %v, want ErrBadTTL", ttl, code, err)
		}
	}
	if _, err := store.AddFor("not a web address", time.Minute); !errors.Is(err, links.ErrBadURL) {
		t.Errorf("AddFor of a bad address = %v, want ErrBadURL", err)
	}
	if store.Len() != 1 {
		t.Errorf("Len() = %d after refusals, want 1", store.Len())
	}
	// The real clock is the default.
	real := links.NewStore()
	code, err := real.AddFor("https://example.com/now", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := real.Resolve(code); err != nil {
		t.Errorf("on the real clock, a link an hour long resolves at once: %v", err)
	}
}

func TestPurge(t *testing.T) {
	c := newClock()
	store := links.NewStoreWithClock(c.now)
	short, _ := store.AddFor("https://example.com/1", time.Minute)
	long, _ := store.AddFor("https://example.com/2", time.Hour)
	forever, _ := store.Add("https://example.com/3")
	brief, _ := store.AddFor("https://example.com/4", time.Second)
	if short != "1" || long != "2" || forever != "3" || brief != "4" {
		t.Fatalf("codes %q %q %q %q, want 1 2 3 4 in order", short, long, forever, brief)
	}
	if n := store.Purge(); n != 0 {
		t.Fatalf("Purge() before anything expired = %d, want 0", n)
	}
	c.move(2 * time.Minute)
	if n := store.Purge(); n != 2 {
		t.Fatalf("Purge() = %d, want 2", n)
	}
	if store.Len() != 2 {
		t.Fatalf("Len() after purging = %d, want 2", store.Len())
	}
	for _, code := range []string{short, brief} {
		if _, err := store.Resolve(code); !errors.Is(err, links.ErrNotFound) {
			t.Errorf("a purged code %q: Resolve = %v, want ErrNotFound", code, err)
		}
	}
	if _, err := store.Resolve(long); err != nil {
		t.Errorf("a live link was purged: %v", err)
	}
	next, err := store.Add("https://example.com/5")
	if err != nil || next != "5" {
		t.Fatalf("the next code is %q, %v, want 5: a purged code is never given out again", next, err)
	}
	if n := store.Purge(); n != 0 {
		t.Fatalf("a second Purge() = %d, want 0", n)
	}
}
