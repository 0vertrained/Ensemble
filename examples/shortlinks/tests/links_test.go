package tests

import (
	"errors"
	"fmt"
	"sync"
	"testing"

	"example.com/shortlinks/links"
)

func TestAddThenResolve(t *testing.T) {
	store := links.NewStore()
	code, err := store.Add(" https://example.com/a/long/path?x=1 ")
	if err != nil {
		t.Fatal(err)
	}
	if code != "1" {
		t.Fatalf("the first code is %q, want 1", code)
	}
	address, err := store.Resolve(code)
	if err != nil || address != "https://example.com/a/long/path?x=1" {
		t.Fatalf("Resolve(%q) = %q, %v", code, address, err)
	}
}

func TestCodesInOrderInBase62(t *testing.T) {
	store := links.NewStore()
	var codes []string
	for i := 0; i < 63; i++ {
		code, err := store.Add(fmt.Sprintf("http://example.com/%d", i))
		if err != nil {
			t.Fatal(err)
		}
		codes = append(codes, code)
	}
	for at, want := range map[int]string{0: "1", 8: "9", 9: "a", 34: "z", 35: "A", 60: "Z", 61: "10", 62: "11"} {
		if codes[at] != want {
			t.Errorf("code %d is %q, want %q", at+1, codes[at], want)
		}
	}
	if store.Len() != 63 {
		t.Errorf("Len() = %d, want 63", store.Len())
	}
}

func TestBadAddressesAreRefused(t *testing.T) {
	store := links.NewStore()
	for _, raw := range []string{"", "example.com", "ftp://example.com/x", "https://", "not a url at all"} {
		if _, err := store.Add(raw); !errors.Is(err, links.ErrBadURL) {
			t.Errorf("Add(%q) = %v, want ErrBadURL", raw, err)
		}
	}
	if store.Len() != 0 {
		t.Errorf("Len() = %d after refusals, want 0", store.Len())
	}
}

func TestUnknownCode(t *testing.T) {
	if _, err := links.NewStore().Resolve("zz"); !errors.Is(err, links.ErrNotFound) {
		t.Fatalf("Resolve of an unknown code = %v, want ErrNotFound", err)
	}
}

func TestSafeFromManyGoroutines(t *testing.T) {
	store := links.NewStore()
	var wait sync.WaitGroup
	seen := sync.Map{}
	for i := 0; i < 50; i++ {
		wait.Add(1)
		go func(i int) {
			defer wait.Done()
			code, err := store.Add(fmt.Sprintf("https://example.com/%d", i))
			if err != nil {
				t.Error(err)
				return
			}
			if _, twice := seen.LoadOrStore(code, i); twice {
				t.Errorf("code %q given out twice", code)
			}
		}(i)
	}
	wait.Wait()
	if store.Len() != 50 {
		t.Errorf("Len() = %d, want 50", store.Len())
	}
}
