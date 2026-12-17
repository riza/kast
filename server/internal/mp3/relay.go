package mp3

import (
	"bufio"
	"context"
	"errors"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"sync"
	"time"
)

const (
	maxRelays    = 32
	maxListeners = 32 // per mount
	queueSize    = 16
	chunkSize    = 4096
)

var ErrBusy = errors.New("MP3 stream is at capacity or restarting")

type Hub struct {
	mu           sync.Mutex
	streams      map[string]*relay
	stallTimeout time.Duration
}

func NewHub(stallTimeout time.Duration) *Hub {
	return &Hub{streams: make(map[string]*relay), stallTimeout: stallTimeout}
}

type relay struct {
	key     string
	ctx     context.Context
	cancel  context.CancelFunc
	clients map[*subscription]struct{}
}

func (h *Hub) Subscribe(key, playlist string, serverDone <-chan struct{}, active func() bool) (io.ReadCloser, error) {
	select {
	case <-serverDone:
		return nil, ErrBusy
	default:
	}
	h.mu.Lock()
	defer h.mu.Unlock()

	s, exists := h.streams[key]
	if (exists && (s.ctx.Err() != nil || len(s.clients) >= maxListeners)) || (!exists && len(h.streams) >= maxRelays) {
		return nil, ErrBusy
	}
	if !exists {
		ctx, cancel := context.WithCancel(context.Background())
		s = &relay{key: key, ctx: ctx, cancel: cancel, clients: make(map[*subscription]struct{})}
		h.streams[key] = s
		go h.run(s, playlist, serverDone, active)
	}
	sub := &subscription{hub: h, stream: s, chunks: make(chan []byte, queueSize)}
	s.clients[sub] = struct{}{}
	return sub, nil
}

func (h *Hub) run(s *relay, playlist string, serverDone <-chan struct{}, active func() bool) {
	defer func() {
		s.cancel()
		h.mu.Lock()
		defer h.mu.Unlock()
		for sub := range s.clients {
			h.removeLocked(s, sub)
		}
		delete(h.streams, s.key)
	}()

	go func() {
		tick := time.NewTicker(time.Second)
		defer tick.Stop()
		for {
			select {
			case <-s.ctx.Done():
				return
			case <-serverDone:
				s.cancel()
				return
			case <-tick.C:
				if !active() {
					s.cancel()
					return
				}
			}
		}
	}()

	args := []string{"-nostdin", "-hide_banner", "-loglevel", "error", "-re", "-live_start_index", "-1",
		"-protocol_whitelist", "file", "-i", playlist, "-map", "0:a:0",
		"-c:a", "libmp3lame", "-b:a", "128k", "-ar", "44100", "-ac", "2",
		"-f", "mp3", "-write_xing", "0", "-id3v2_version", "0", "-flush_packets", "1", "pipe:1"}
	// The input is an absolute path to Kast's own HLS playlist, not a user-supplied URL.
	// #nosec G204
	cmd := exec.CommandContext(s.ctx, "ffmpeg", args...)
	out := bufio.NewWriterSize(relayWriter{h, s}, chunkSize)
	cmd.Stdout = out
	cmd.Stderr = os.Stderr
	if err := cmd.Run(); err != nil {
		if s.ctx.Err() == nil {
			slog.Warn("mp3: relay exited", "playlist", playlist, "err", err)
		}
		return
	}
	_ = out.Flush()
}

type relayWriter struct {
	hub    *Hub
	stream *relay
}

func (w relayWriter) Write(p []byte) (int, error) {
	h, s := w.hub, w.stream
	h.mu.Lock()
	defer h.mu.Unlock()
	if err := s.ctx.Err(); err != nil {
		return 0, err
	}
	// A slow client must never block the encoder or skip chunks and keep playing.
	chunk := append([]byte(nil), p...)
	for sub := range s.clients {
		select {
		case sub.chunks <- chunk:
		default:
			h.removeLocked(s, sub)
		}
	}
	return len(p), nil
}

type subscription struct {
	hub     *Hub
	stream  *relay
	chunks  chan []byte
	pending []byte
}

func (s *subscription) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	if len(s.pending) == 0 {
		wait := time.NewTimer(s.hub.stallTimeout)
		defer wait.Stop()
		select {
		case chunk, ok := <-s.chunks:
			if !ok {
				return 0, io.EOF
			}
			s.pending = chunk
		case <-wait.C:
			return 0, io.EOF
		}
	}
	n := copy(p, s.pending)
	s.pending = s.pending[n:]
	return n, nil
}

func (s *subscription) Close() error {
	s.hub.mu.Lock()
	defer s.hub.mu.Unlock()
	s.hub.removeLocked(s.stream, s)
	return nil
}

func (h *Hub) removeLocked(s *relay, sub *subscription) {
	if _, ok := s.clients[sub]; !ok {
		return
	}
	delete(s.clients, sub)
	close(sub.chunks)
	if len(s.clients) == 0 {
		s.cancel()
	}
}
