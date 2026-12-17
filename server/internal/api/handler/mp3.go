package handler

import (
	"io"
	"net"
	"os"
	"path/filepath"
	"time"

	"github.com/gofiber/fiber/v2"
	"github.com/riza/kast/internal/api/respond"
	"github.com/riza/kast/internal/hls"
	"github.com/riza/kast/internal/mount"
	"github.com/riza/kast/internal/mp3"
)

type MP3 struct {
	Mounts    *mount.Manager
	Segmenter *hls.Segmenter
	Relay     *mp3.Hub
}

func (h *MP3) ServeHTTP(c *fiber.Ctx) error {
	name := "/" + c.Params("mount")
	m, err := h.Mounts.Get(name)
	if err != nil || !m.MP3Enabled {
		return respond.Error(c, fiber.StatusNotFound, "MP3 stream not found")
	}
	playlist, err := filepath.Abs(h.Segmenter.PlaylistPath(name))
	if err != nil {
		return respond.Error(c, fiber.StatusInternalServerError, "cannot locate stream")
	}
	if _, err := os.Stat(playlist); err != nil || m.Status != mount.StatusLive {
		c.Set("Retry-After", "5")
		return respond.Error(c, fiber.StatusServiceUnavailable, "stream is not ready")
	}

	var sub io.ReadCloser
	if c.Method() != fiber.MethodHead {
		// Capture the shutdown channel, not Fiber's pooled request context.
		sub, err = h.Relay.Subscribe(m.ID, playlist, c.Context().Done(), func() bool {
			current, err := h.Mounts.Get(name)
			return err == nil && current.ID == m.ID && current.MP3Enabled && current.Status == mount.StatusLive
		})
		if err != nil {
			c.Set("Retry-After", "5")
			return respond.Error(c, fiber.StatusServiceUnavailable, err.Error())
		}
	}
	c.Set("Content-Type", "audio/mpeg")
	c.Set("Cache-Control", "no-store, no-transform")
	c.Set("X-Accel-Buffering", "no")
	if sub == nil {
		return nil
	}
	// Scope the rolling write deadline to this stream, not other routes.
	c.Context().Response.Header.SetConnectionClose()
	c.Context().Response.ImmediateHeaderFlush = true
	return c.SendStream(&streamBody{ReadCloser: sub, conn: c.Context().Conn()})
}

type streamBody struct {
	io.ReadCloser
	conn net.Conn
}

func (b *streamBody) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	if n > 0 {
		if deadlineErr := b.conn.SetWriteDeadline(time.Now().Add(10 * time.Second)); deadlineErr != nil {
			return 0, deadlineErr
		}
	}
	return n, err
}
