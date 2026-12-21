import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test"

test.describe.configure({ mode: "default" })

async function openDashboard(page: Page) {
  await page.goto("/")
  await expect(page).toHaveURL(/\/dashboard$/)
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible()
}

async function expectNoPageOverflow(page: Page, width: number) {
  const size = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }))
  console.log(`width=${width} layout=${JSON.stringify(size)}`)
  expect(size).toEqual({ viewport: width, document: width, body: width })
}

async function centerIsReachable(control: Locator) {
  return control.evaluate(element => {
    const { left, top, width, height } = element.getBoundingClientRect()
    return element.contains(document.elementFromPoint(left + width / 2, top + height / 2))
  })
}

async function seedSchedule(request: APIRequestContext, width: number) {
  const suffix = `${width}-${crypto.randomUUID().slice(0, 8)}`
  const mount = `responsive-${suffix}`
  const name = `Morning shop mix ${width}`
  const mountResponse = await request.post("/api/mounts", {
    data: { name: `/${mount}`, source_password: "isolated-source-password" },
  })
  await expect(mountResponse).toBeOK()
  const playlist = await request.post("/api/playlists", { data: { name: `Shop mix ${width}` } })
  await expect(playlist).toBeOK()
  const { id: playlistId } = await playlist.json()
  const schedule = await request.post("/api/schedules", {
    data: {
      name,
      mount: `/${mount}`,
      playlist_id: playlistId,
      days_mask: 62,
      start_minutes: 360,
      end_minutes: 600,
      enabled: false,
    },
  })
  await expect(schedule).toBeOK()
  const { id } = await schedule.json()
  return { id, name, mount, playlistId }
}

for (const [width, height] of [[320, 568], [375, 667], [390, 844], [1280, 800]]) {
  const mobile = width !== 1280

  test.describe(`${width}px`, () => {
    test.use({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile })

    if (mobile) {
      test("menu supports touch, keyboard and navigation", async ({ page }, testInfo) => {
        await openDashboard(page)
        const menu = page.getByRole("button", { name: "Open navigation" })
        const drawer = page.getByRole("dialog", { name: "Navigation" })
        await expect(menu, `mobile navigation trigger at ${width}px`).toBeVisible()
        await expect(menu).toHaveAttribute("aria-expanded", "false")

        await menu.tap()
        await expect(drawer.getByRole("link", { name: "Schedules" })).toBeVisible()
        await expectNoPageOverflow(page, width)
        await page.screenshot({ path: testInfo.outputPath("menu.png"), animations: "disabled" })
        await drawer.getByRole("button", { name: "Close" }).tap()
        await expect(drawer).toBeHidden()
        await expect(menu).toBeFocused()

        await menu.press("Enter")
        await expect(drawer).toBeVisible()
        await expect.poll(() => drawer.evaluate(el => el.contains(document.activeElement))).toBe(true)
        await page.keyboard.press("Shift+Tab")
        await expect.poll(() => drawer.evaluate(el => el.contains(document.activeElement))).toBe(true)
        await page.keyboard.press("Escape")
        await expect(drawer).toBeHidden()
        await expect(menu).toBeFocused()

        await menu.tap()
        await expect(drawer).toBeVisible()
        await page.touchscreen.tap(width - 10, 100)
        await expect(drawer).toBeHidden()

        await menu.tap()
        await drawer.getByRole("link", { name: "Schedules" }).tap()
        await expect(page).toHaveURL(/\/scheduled-playlists$/)
        await expect(drawer).toBeHidden()
        await expect(menu).toHaveAttribute("aria-expanded", "false")

        await menu.tap()
        await expect(drawer).toBeVisible()
        await page.setViewportSize({ width: 1280, height: 800 })
        await expect(drawer).toBeHidden()
        await expect(page.getByRole("navigation").getByRole("link", { name: "Schedules" })).toBeVisible()
        await page.setViewportSize({ width, height })
        await expect(menu).toHaveAttribute("aria-expanded", "false")
      })
    }

    test("schedule slot controls are reachable and edits persist", async ({ page, request }, testInfo) => {
      const fixture = await seedSchedule(request, width)
      const scheduleEndpoint = `/api/schedules/${fixture.id}`
      try {
        await openDashboard(page)
        const menu = page.getByRole("button", { name: "Open navigation" })
        if (mobile && await menu.isVisible()) await menu.tap()
        if (!mobile) await expect(menu).toBeHidden()
        const schedules = page.getByRole("navigation").getByRole("link", { name: "Schedules" })
        if (mobile) await schedules.tap()
        else await schedules.click()

        await expect(page).toHaveURL(/\/scheduled-playlists$/)
        await expect(page.getByRole("heading", { name: "Schedules" })).toBeVisible()
        const slot = page.getByText(fixture.name, { exact: true })
        await expect(slot).toBeAttached()
        await page.evaluate(() => document.fonts.ready.then(() => undefined))
        await page.screenshot({ path: testInfo.outputPath("schedules.png"), animations: "disabled" })
        await expectNoPageOverflow(page, width)

        const controls = {
          add: page.getByRole("button", { name: "Add schedule" }),
          edit: page.getByTitle("Edit", { exact: true }),
          delete: page.getByTitle("Delete", { exact: true }),
          active: page.getByRole("switch"),
        }
        const reachable = {
          add: await centerIsReachable(controls.add),
          edit: await centerIsReachable(controls.edit),
          delete: await centerIsReachable(controls.delete),
          active: await centerIsReachable(controls.active),
        }
        console.log(`width=${width} reachable=${JSON.stringify(reachable)}`)
        expect(reachable, `schedule controls reachable at ${width}px`).toEqual({
          add: true, edit: true, delete: true, active: true,
        })
        await expect(slot).toBeVisible()
        await expect(page.getByText("06:00–10:00", { exact: true })).toBeVisible()
        await expect(page.getByText("Mon–Fri", { exact: true })).toBeVisible()

        if (mobile) await controls.edit.tap()
        else await controls.edit.click()
        const dialog = page.getByRole("dialog", { name: "Edit schedule" })
        const revisedName = `Saturday shop mix ${width}`
        await expect(dialog.getByPlaceholder("Morning Mix")).toHaveValue(fixture.name)
        await dialog.getByPlaceholder("Morning Mix").fill(revisedName)
        const saturday = dialog.getByTitle("Sat", { exact: true })
        if (mobile) await saturday.tap()
        else await saturday.click()
        await page.screenshot({ path: testInfo.outputPath("edit.png"), animations: "disabled" })
        await expectNoPageOverflow(page, width)
        const save = dialog.getByRole("button", { name: "Save changes" })
        await expect.poll(() => centerIsReachable(save), { message: "Save is reachable while the form is open" }).toBe(true)
        if (mobile) await save.tap()
        else await save.click()
        await expect(dialog).toBeHidden()
        await expect(page.getByText(revisedName, { exact: true })).toBeVisible()

        const [readback] = await Promise.all([
          page.waitForResponse(
            response => new URL(response.url()).pathname === "/api/schedules" && response.request().method() === "GET",
            { timeout: 10_000 },
          ),
          page.reload({ waitUntil: "domcontentloaded" }),
        ])
        expect(readback.ok()).toBe(true)
        expect(await readback.json()).toContainEqual(expect.objectContaining({
          id: fixture.id, name: revisedName, days_mask: 126, start_minutes: 360, end_minutes: 600, enabled: false,
        }))
        await expect(page.getByText(revisedName, { exact: true })).toBeVisible()
        await expect(page.getByText("Mon, Tue, Wed, Thu, Fri, Sat", { exact: true })).toBeVisible()

        if (!mobile) {
          await page.getByRole("navigation").getByRole("link", { name: "Overview" }).click()
          await expect(page).toHaveURL(/\/dashboard$/)
          await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible()
        }
      } finally {
        await expect(await request.delete(scheduleEndpoint)).toBeOK()
        await expect(await request.delete(`/api/mounts/${fixture.mount}`)).toBeOK()
        await expect(await request.delete(`/api/playlists/${fixture.playlistId}`)).toBeOK()
      }
    })
  })
}
