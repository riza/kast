package handler

import (
	"errors"
	"log/slog"
	"strings"

	"github.com/gofiber/fiber/v2"
	"github.com/riza/kast/internal/api/respond"
	"github.com/riza/kast/internal/djmanager"
	"github.com/riza/kast/internal/mount"
	"github.com/riza/kast/internal/webhook"
)

// Mounts groups mount-related handlers with shared dependencies.
type Mounts struct {
	Manager   *mount.Manager
	DJManager *djmanager.Manager
	Webhooks  *webhook.Manager
	PublicURL string
}

type mountResponse struct {
	*mount.Mount
	MP3StreamURL string `json:"mp3_stream_url,omitempty"`
}

func (h *Mounts) response(m *mount.Mount) mountResponse {
	resp := mountResponse{Mount: m}
	if m.MP3Enabled {
		resp.MP3StreamURL = strings.TrimRight(h.PublicURL, "/") + "/stream" + m.Name + ".mp3"
	}
	return resp
}

// List godoc: GET /api/mounts
func (h *Mounts) List(c *fiber.Ctx) error {
	mounts := h.Manager.List()
	out := make([]mountResponse, 0, len(mounts))
	for _, m := range mounts {
		out = append(out, h.response(m))
	}
	return respond.OK(c, out)
}

// Get godoc: GET /api/mounts/:name
func (h *Mounts) Get(c *fiber.Ctx) error {
	name := "/" + c.Params("name")
	mt, err := h.Manager.Get(name)
	if errors.Is(err, mount.ErrNotFound) {
		return respond.Error(c, fiber.StatusNotFound, "mount not found")
	}
	return respond.OK(c, h.response(mt))
}

// Create godoc: POST /api/mounts
func (h *Mounts) Create(c *fiber.Ctx) error {
	var req mount.CreateRequest
	if err := c.BodyParser(&req); err != nil {
		return respond.Error(c, fiber.StatusBadRequest, "invalid JSON")
	}
	mt, err := h.Manager.Create(req)
	if errors.Is(err, mount.ErrAlreadyExists) {
		return respond.Error(c, fiber.StatusConflict, "mount already exists")
	}
	if err != nil {
		return respond.Error(c, fiber.StatusBadRequest, err.Error())
	}
	if h.Webhooks != nil {
		h.Webhooks.Emit("mount.created", mt)
	}
	return respond.Created(c, h.response(mt))
}

// Update godoc: PATCH /api/mounts/:name
func (h *Mounts) Update(c *fiber.Ctx) error {
	name := "/" + c.Params("name")
	var req mount.MetadataUpdate
	if err := c.BodyParser(&req); err != nil {
		return respond.Error(c, fiber.StatusBadRequest, "invalid JSON")
	}

	// Snapshot audio config before update to detect changes.
	before, _ := h.Manager.Get(name)

	err := h.Manager.UpdateMetadata(name, req)
	if errors.Is(err, mount.ErrNotFound) {
		return respond.Error(c, fiber.StatusNotFound, "mount not found")
	}
	if err != nil {
		return respond.Error(c, fiber.StatusBadRequest, err.Error())
	}
	mt, err := h.Manager.Get(name)
	if err != nil {
		return respond.Error(c, fiber.StatusNotFound, "mount not found")
	}

	// Restart AutoDJ if audio config changed and a session is running.
	autodjRestarted := false
	if h.DJManager != nil && before != nil {
		audioChanged := (req.Codec != "" && req.Codec != before.Codec) ||
			(req.Bitrate != "" && req.Bitrate != before.Bitrate) ||
			(req.Protocol != "" && req.Protocol != before.Protocol)
		if audioChanged {
			if restarted, err := h.DJManager.RestartMount(name); err != nil {
				slog.Warn("mounts: autodj restart after audio change failed", "mount", name, "err", err)
			} else {
				autodjRestarted = restarted
			}
		}
	}

	if h.Webhooks != nil {
		h.Webhooks.Emit("mount.metadata.updated", mt)
	}
	type updateResp struct {
		mountResponse
		AutoDJRestarted bool `json:"autodj_restarted"`
	}
	return respond.OK(c, updateResp{mountResponse: h.response(mt), AutoDJRestarted: autodjRestarted})
}

// Delete godoc: DELETE /api/mounts/:name
func (h *Mounts) Delete(c *fiber.Ctx) error {
	name := "/" + c.Params("name")
	if err := h.Manager.Delete(name); errors.Is(err, mount.ErrNotFound) {
		return respond.Error(c, fiber.StatusNotFound, "mount not found")
	}
	if h.Webhooks != nil {
		h.Webhooks.Emit("mount.deleted", fiber.Map{"name": name})
	}
	return c.SendStatus(fiber.StatusNoContent)
}
