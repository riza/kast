package mp3

import (
	"context"
	"io"
	"testing"
	"time"
)

func TestSlowListenerDoesNotBlockRelay(t *testing.T) {
	h := NewHub(time.Second)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s := &relay{ctx: ctx, cancel: cancel, clients: make(map[*subscription]struct{})}
	fast := &subscription{hub: h, stream: s, chunks: make(chan []byte, 1)}
	slow := &subscription{hub: h, stream: s, chunks: make(chan []byte, 1)}
	s.clients[fast] = struct{}{}
	s.clients[slow] = struct{}{}
	w := relayWriter{h, s}

	for _, payload := range []string{"first", "second"} {
		if _, err := w.Write([]byte(payload)); err != nil {
			t.Fatal(err)
		}
		p := make([]byte, len(payload))
		if _, err := io.ReadFull(fast, p); err != nil || string(p) != payload {
			t.Fatalf("fast client read %q with error %v", p, err)
		}
	}
	if _, ok := s.clients[slow]; ok {
		t.Fatal("slow client was not disconnected")
	}
	if ctx.Err() != nil {
		t.Fatal("relay stopped with a listener still connected")
	}
	_ = fast.Close()
	if ctx.Err() == nil {
		t.Fatal("relay did not stop after the last listener disconnected")
	}
}
