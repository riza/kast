import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test"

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

async function seedMount(request: APIRequestContext, name: string, data: Record<string, string>) {
  const response = await request.post("/api/mounts", {
    data: { name, source_password: "isolated-source-password", ...data },
  })
  await expect(response).toBeOK()
  return name.slice(1)
}

// Painted text box: the text range clipped to its element, so an ellipsized
// desktop cell counts only the part that is actually drawn.
async function textBox(field: Locator) {
  return field.evaluate(element => {
    const range = document.createRange()
    range.selectNodeContents(element)
    const text = range.getBoundingClientRect()
    const box = element.getBoundingClientRect()
    return {
      left: Math.max(text.left, box.left), top: Math.max(text.top, box.top),
      right: Math.min(text.right, box.right), bottom: Math.min(text.bottom, box.bottom),
      clipped: text.right > box.right + 1 || text.bottom > box.bottom + 1,
    }
  })
}

type Box = Awaited<ReturnType<typeof textBox>>
const overlaps = (a: Box, b: Box) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1

for (const [width, height] of [[320, 568], [375, 667], [390, 844], [1280, 800]]) {
  const phone = width < 768

  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height }, isMobile: phone, hasTouch: phone })

    test("mount rows stay readable and actionable", async ({ page, request }, testInfo) => {
      const suffix = crypto.randomUUID().slice(0, 6)
      const longSlug = await seedMount(request, `/december-evening-closing-shift-main-floor-${width}-${suffix}`, {
        codec: "MP3", bitrate: "192k", protocol: "LL-HLS",
      })
      const shortSlug = await seedMount(request, `/lobby-${width}-${suffix}`, { codec: "AAC", bitrate: "128k", protocol: "HLS" })
      const longName = `/${longSlug}`

      try {
        await page.goto("/mounts")
        const row = page.locator(".kast-row").filter({ hasText: longName })
        const name = row.getByText(longName, { exact: true })
        await expect(name).toBeVisible()
        await capture(page, testInfo.outputPath("list.png"))

        const size = await page.evaluate(() => ({ viewport: window.innerWidth, document: document.documentElement.scrollWidth }))
        expect(size).toEqual({ viewport: width, document: width })

        const fields: Record<string, Locator> = {
          name,
          protocol: row.getByText("LL-HLS", { exact: true }),
          codec: row.getByText("MP3 · 192k", { exact: true }),
          listeners: row.getByText("0", { exact: true }),
        }
        if (phone) {
          fields.status = row.getByText("idle", { exact: true })
          for (const label of ["Protocol", "Codec", "Listeners"]) await expect(row.getByText(label, { exact: true })).toBeVisible()
          await expect(page.getByText("Codec / Bitrate", { exact: true })).toBeHidden()
        } else {
          await expect(page.getByText("Codec / Bitrate", { exact: true })).toBeVisible()
          await expect(row.getByText("Listeners", { exact: true })).toBeHidden()
        }
        const rowBox = (await row.boundingBox())!
        const boxes: Record<string, Box> = {}
        for (const [key, field] of Object.entries(fields)) {
          await expect(field, key).toBeVisible()
          boxes[key] = await textBox(field)
          expect(boxes[key].left, `${key} left edge`).toBeGreaterThanOrEqual(Math.max(0, rowBox.x) - 1)
          expect(boxes[key].right, `${key} right edge`).toBeLessThanOrEqual(Math.min(width, rowBox.x + rowBox.width) + 1)
          if (phone) expect(boxes[key].clipped, `${key} fully drawn`).toBe(false)
        }
        console.log(`width=${width} fields=${JSON.stringify(boxes)}`)
        const keys = Object.keys(boxes)
        for (const [i, a] of keys.entries()) {
          for (const b of keys.slice(i + 1)) expect(overlaps(boxes[a], boxes[b]), `${a} overlaps ${b}`).toBe(false)
        }

        const search = page.getByPlaceholder("Search mounts…")
        await expectReachable(search)
        await search.fill(`lobby-${width}-${suffix}`)
        await expect(row).toBeHidden()
        await expect(page.locator(".kast-row").filter({ hasText: `/${shortSlug}` })).toBeVisible()
        await search.fill("")
        await expect(name).toBeVisible()

        const live = page.getByRole("button", { name: /^live \d+$/i })
        await expectReachable(live)
        if (phone) await live.tap()
        else await live.click()
        await expect(page.getByText("No mounts match your filters")).toBeVisible()
        const all = page.getByRole("button", { name: /^all \d+$/i })
        await expectReachable(all)
        await all.press("Enter")
        await expect(name).toBeVisible()

        const create = page.getByRole("button", { name: "New Mount" })
        await expectReachable(create)
        if (phone) await create.tap()
        else await create.press("Enter")
        await expect(page.getByRole("heading", { name: "New Mount" })).toBeVisible()
        const cancel = page.getByRole("button", { name: "Cancel", exact: true })
        await expectReachable(cancel)
        await capture(page, testInfo.outputPath("new-mount.png"))
        await cancel.click()
        await expect(page.getByRole("heading", { name: "New Mount" })).toBeHidden()

        const open = page.getByRole("button", { name: `Open ${longName}` })
        await expectReachable(open)
        await expectReachable(page.getByRole("button", { name: "Copy HLS URL" }).first())
        if (phone) {
          await name.tap()
        } else {
          await open.focus()
          await page.keyboard.press("Enter")
        }
        await expect(page).toHaveURL(new RegExp(`/mounts/${longSlug}$`))
        await expect(page.getByText(longName).first()).toBeVisible()
        await capture(page, testInfo.outputPath("detail.png"))
      } finally {
        for (const slug of [longSlug, shortSlug]) await request.delete(`/api/mounts/${slug}`)
      }
    })
  })
}
