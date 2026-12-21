import { expect, test, type Locator, type Page } from "@playwright/test"
import { seedPlaylist, seedTracks } from "./support/seed"

const longName = "December shop music for the late evening and closing shift"
const missingPaths = ["missing-december-a.mp3", "missing-december-b.mp3"]

async function capture(page: Page, path: string) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  await page.screenshot({ path, animations: "disabled" })
}

async function expectReachable(control: Locator) {
  await expect(control).toBeInViewport({ ratio: 1 })
  await expect.poll(() => control.evaluate(element => {
    const { left, top, width, height } = element.getBoundingClientRect()
    return element.contains(document.elementFromPoint(left + width / 2, top + height / 2))
  })).toBe(true)
}

for (const [width, height] of [[320, 568], [375, 667], [390, 844], [1280, 800]]) {
  const phone = width < 768

  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height }, isMobile: phone, hasTouch: phone })

    test("playlist details and actions fit the viewport", async ({ page, request }, testInfo) => {
      const fixture = await seedPlaylist(request, { name: longName, mode: "sequential", trackPaths: missingPaths })
      const empty = await seedPlaylist(request, { name: "Empty December mix", mode: "sequential", trackPaths: [] })
      const tracks = await seedTracks(request, { folder: "December fixture", titles: ["Closing song"] })
      const playable = await seedPlaylist(request, {
        name: "Ready to play", mode: "sequential", trackPaths: tracks.map(track => track.path),
      })

      try {
        await page.goto("/playlists")
        const list = page.getByRole("heading", { name: "Playlists", exact: true })
        const row = page.getByRole("button", { name: new RegExp(`^${longName} 2 tracks`) })
        const back = page.getByRole("button", { name: "Back to playlists" })
        const heading = page.getByRole("heading", { name: longName, exact: true })
        await expect(row).toBeVisible()
        await capture(page, testInfo.outputPath("list.png"))

        if (phone) await row.tap()
        else await row.press("Enter")
        await expect(heading).toBeVisible()
        await expect(page.getByText("2 missing", { exact: false })).toBeVisible()
        await capture(page, testInfo.outputPath("missing.png"))

        const layout = await heading.evaluate(element => {
          const range = document.createRange()
          range.selectNodeContents(element)
          const title = range.getBoundingClientRect()
          const heading = element.getBoundingClientRect()
          return {
            viewport: window.innerWidth,
            document: document.documentElement.scrollWidth,
            headingWidth: Math.round(heading.width),
            fits: title.left >= heading.left - 1 && title.right <= Math.min(heading.right + 1, window.innerWidth),
          }
        })
        console.log(`width=${width} title=${JSON.stringify(layout)}`)
        expect(layout.viewport).toBe(width)
        expect(layout.document).toBe(width)
        if (phone) expect(layout.fits, `full playlist title at ${width}px`).toBe(true)

        if (phone) {
          await expect(list).toBeHidden()
          await expect(back).toBeFocused()
          await expectReachable(back)
        } else {
          await expect(list).toBeVisible()
          await expect(row).toBeVisible()
          await expect(back).toBeHidden()
          const rowBox = (await row.boundingBox())!
          const headingBox = (await heading.boundingBox())!
          expect(rowBox.x + rowBox.width).toBeLessThan(headingBox.x)
        }

        const add = page.getByRole("button", { name: "Add tracks", exact: true }).first()
        await expectReachable(add)
        if (phone) await add.tap()
        else await add.press("Enter")
        const dialog = page.getByRole("dialog", { name: "Add Tracks" })
        await expect(dialog).toBeVisible()
        await dialog.getByPlaceholder("Search tracks…").fill("Closing song")
        await expect(dialog.getByText("Closing song", { exact: true })).toBeVisible()
        const cancel = dialog.getByRole("button", { name: "Cancel" })
        await expectReachable(cancel)
        await capture(page, testInfo.outputPath("add-tracks.png"))
        if (phone) await cancel.tap()
        else await cancel.press("Enter")
        await expect(dialog).toBeHidden()
        await expect(heading).toBeVisible()

        if (phone) {
          await expect(add).toBeFocused()
          const remove = page.getByRole("button", { name: "Delete playlist" })
          await expectReachable(remove)
          await page.keyboard.press("Tab")
          await expect(remove).toBeFocused()
          await page.keyboard.press("Enter")
          const confirmation = page.getByRole("alertdialog")
          await expect(confirmation).toBeVisible()
          await expect(confirmation.getByRole("heading")).toContainText(longName)
          await page.keyboard.press("Escape")
          await expect(confirmation).toBeHidden()

          await expect(page.getByText("No playlist tracks are available")).toBeVisible()
          await expect(page.getByText("Playlist is empty")).toBeHidden()
          await back.tap()
          await expect(row).toBeFocused()
          await expect(heading).toBeHidden()
          await expectReachable(page.getByRole("button", { name: "New playlist" }))
          await expectReachable(page.getByRole("button", { name: "Import from YouTube" }))
        }

        await page.getByRole("button", { name: /^Empty December mix/ }).press("Enter")
        await expect(page.getByText("Playlist is empty")).toBeVisible()
        await capture(page, testInfo.outputPath("empty.png"))
        if (phone) {
          await expect(back).toBeFocused()
          await page.keyboard.press("Enter")
          await expect(page.getByRole("button", { name: /^Empty December mix/ })).toBeFocused()
        }

        await page.getByRole("button", { name: /^Ready to play/ }).press("Enter")
        await expect(page.getByText("Closing song", { exact: true })).toBeVisible()
        await expectReachable(page.getByPlaceholder("Filter…"))
        if (phone) {
          await expectReachable(page.getByRole("button", { name: "Remove Closing song" }))
          const rename = page.getByRole("button", { name: "Rename Ready to play" })
          await rename.press("Enter")
          await expect(page.getByRole("textbox", { name: "Playlist name" })).toBeFocused()
          const cancelRename = page.getByRole("button", { name: "Cancel", exact: true })
          await expectReachable(cancelRename)
          await cancelRename.tap()
          await expect(rename).toBeFocused()
        }
        await capture(page, testInfo.outputPath("playable.png"))

        const readback = await request.get(`/api/playlists/${fixture.id}`)
        await expect(readback).toBeOK()
        expect(await readback.json()).toMatchObject({ name: longName, track_paths: missingPaths })
      } finally {
        for (const id of [fixture.id, empty.id, playable.id]) await request.delete(`/api/playlists/${id}`)
      }
    })
  })
}
