package middleware

import (
	"log/slog"
	"time"

	"github.com/gofiber/fiber/v2"
)

// Logger returns structured request/response logging middleware using slog.
func Logger() fiber.Handler {
	return func(c *fiber.Ctx) error {
		start := time.Now()
		err := c.Next()
		args := []any{
			"method", c.Method(),
			"path", c.Path(),
			"status", c.Response().StatusCode(),
			"duration_ms", time.Since(start).Milliseconds(),
			"remote", c.IP(),
		}
		// Body() consumes a streaming response instead of returning its size.
		if !c.Response().IsBodyStream() {
			args = append(args, "bytes", len(c.Response().Body()))
		}
		slog.Debug("request", args...)
		return err
	}
}
