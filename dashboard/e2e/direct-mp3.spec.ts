import { expect, test } from "@playwright/test"
import { E2E_BACKEND_URL } from "./support/paths"
import { seedMount, seedPlaylist, seedTracks, startAutoDJ, stopAutoDJ } from "./support/seed"

test("a mount can opt in to a browser-playable direct MP3 stream", async ({ page, request }) => {
  const { slug } = await seedMount(request, "mp3")
  const url = `${E2E_BACKEND_URL}/stream/${slug}.mp3`
  expect((await request.get(url)).status()).toBe(404)

  const [track] = await seedTracks(request, { folder: slug, titles: [slug] })
  const playlist = await seedPlaylist(request, { mode: "sequential", trackPaths: [track.path] })
  await startAutoDJ(request, slug, playlist.id)
  try {
    await page.goto(`/mounts/${slug}`)
    await page.getByRole("tab", { name: "Info" }).click()
    await page.getByRole("button", { name: "Edit", exact: true }).click()
    const mp3Toggle = page.getByRole("switch", { name: "Enable direct MP3 stream", exact: true })
    await expect(mp3Toggle).not.toBeChecked()
    await mp3Toggle.press("Space")
    await expect(mp3Toggle).toBeChecked()
    await page.getByRole("button", { name: "Save Changes" }).click()
    await expect(page.getByText(url, { exact: true })).toBeVisible()

    const hlsURL = `${E2E_BACKEND_URL}/hls/${slug}/index.m3u8`
    await expect.poll(async () => (await request.get(hlsURL)).status(), { timeout: 20_000 }).toBe(200)
    const head = await request.head(url)
    expect(head.status()).toBe(200)
    expect(head.headers()["content-type"]).toBe("audio/mpeg")

    // Exercise cross-origin playback using the browser's native audio element.
    await page.evaluate(src => {
      const audio = document.createElement("audio")
      audio.id = "mp3-test-audio"
      audio.crossOrigin = "anonymous"
      audio.controls = true
      const button = document.createElement("button")
      button.textContent = "Play MP3 test stream"
      button.onclick = () => { audio.src = src; void audio.play() }
      document.body.prepend(button, audio)
    }, url)
    await page.getByRole("button", { name: "Play MP3 test stream" }).click()
    await expect.poll(() => page.locator("#mp3-test-audio").evaluate(element => {
      const audio = element as HTMLAudioElement
      return { playing: !audio.paused && audio.currentTime > 0.5, error: audio.error?.message ?? null }
    }), { timeout: 15_000 }).toEqual({ playing: true, error: null })

    // The same stream must also work through the dashboard's single-port proxy.
    const proxied = await page.evaluate(async path => {
      const response = await fetch(path, { signal: AbortSignal.timeout(10_000) })
      const reader = response.body!.getReader()
      try {
        const { value } = await reader.read()
        return { status: response.status, type: response.headers.get("content-type"), bytes: value?.byteLength ?? 0 }
      } finally {
        await reader.cancel()
      }
    }, `/stream/${slug}.mp3`)
    expect(proxied.status).toBe(200)
    expect(proxied.type).toBe("audio/mpeg")
    expect(proxied.bytes).toBeGreaterThan(0)

    await page.getByRole("button", { name: "Edit", exact: true }).click()
    await expect(mp3Toggle).toBeChecked()
    await mp3Toggle.click()
    await expect(mp3Toggle).not.toBeChecked()
    await page.getByRole("button", { name: "Save Changes" }).click()
    await expect(page.getByText(url, { exact: true })).toHaveCount(0)
    expect((await request.get(url)).status()).toBe(404)
    expect((await request.get(hlsURL)).status()).toBe(200)
  } finally {
    await stopAutoDJ(request, slug)
  }
})
