import { expect, test, type Page } from "@playwright/test";
import { ACCOUNTS, DEMO_PASSWORD, expectNoHorizontalScroll } from "./helpers";

test.use({ channel: "chrome", reducedMotion: "reduce", launchOptions: { args: ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-gpu-rasterization"] } });

async function enter(page: Page, phone: string, route = "/timetable") {
  await page.goto("/login?next=" + encodeURIComponent(route));
  await page.getByLabel("Mobile number or email").fill(phone);
  await page.getByLabel("Password").fill(DEMO_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**" + route, { timeout: 55_000 });
}

const shots = process.env.WEEK_SHOTS;
if (shots) {
  for (const [role, phone] of Object.entries({ owner: ACCOUNTS.owner, reception: ACCOUNTS.adminGeeta, teacher: ACCOUNTS.teacher, student: ACCOUNTS.student, parent: ACCOUNTS.parent })) {
    test("week screenshots " + role, async ({ page }) => {
      await enter(page, phone);
      await expect(page.getByTestId("week")).toBeVisible();
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
        await expectNoHorizontalScroll(page);
        await page.screenshot({ path: `${shots}/${role}-${width}.png`, fullPage: true, animations: "disabled" });
        if (width === 1440) await page.pdf({ path: `${shots}/${role}.pdf`, preferCSSPageSize: true });
      }
    });
  }
}

test("owner edits from a class and opens a free slot with the date and times filled in", async ({ page }) => {
  await enter(page, ACCOUNTS.owner);
  await page.getByRole("link", { name: "Next week" }).click();
  await expect(page).toHaveURL(/date=/);
  await page.locator("select[name=teacher]").selectOption({ index: 1 });
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await expect(page).toHaveURL(/teacher=[a-f0-9]/);
  const table = page.getByTestId("week");
  await table.getByRole("button", { name: /^Change / }).first().click();
  await expect(page.getByRole("dialog", { name: "Change class" })).toBeVisible();
  await page.keyboard.press("Escape");
  const slot = table.getByRole("button", { name: /^Add class on / }).first();
  const label = await slot.getAttribute("aria-label");
  await slot.click();
  const dialog = page.getByRole("dialog", { name: "Add an extra class" });
  const date = await dialog.getByLabel("Date").inputValue();
  expect(label).toContain(new Date(date).toLocaleDateString("en-IN", { weekday: "long", timeZone: "UTC" }));
  for (const field of ["Starts", "Ends"]) expect(label).toContain(await dialog.getByLabel(field).inputValue());
});
