import { expect, test } from "@playwright/test";
import { centre } from "../../src/components/intro/centre";
import { expectNoHorizontalScroll } from "./helpers";

test("the student and parent previews work by keyboard without scripts", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    await page.goto("/student-app");
    await page.getByRole("radio", { name: "Live classes" }).focus();
    for (const screen of ["live", "timetable", "tests", "study", "fees", "marks"]) {
      const preview = page.locator("figure:visible");
      await expect(preview.getByText("Sample")).toBeVisible();
      await expect(preview.locator("img")).toHaveAttribute("src", `/screens/${screen}.webp`);
      await preview.scrollIntoViewIfNeeded();
      await expect.poll(() => preview.locator("img").evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
      await expectNoHorizontalScroll(page);
      await page.keyboard.press("ArrowRight");
    }
  } finally {
    await context.close();
  }
});

test("contact has both call links, directions and an opt-in WhatsApp link", async ({ page }) => {
  await page.goto("/contact");
  const main = page.getByRole("main");
  for (const number of centre.phones) await expect(main.locator(`a[href="tel:+91${number}"]`)).toBeVisible();
  await expect(main.getByText(/Call for directions/)).toBeVisible();
  await expect(main.getByRole("link", { name: /WhatsApp/ })).toHaveAttribute("href", `https://wa.me/91${centre.phones[0]}`);
  await expect(page.locator('meta[name="robots"]').first()).toHaveAttribute("content", /noindex/);
});
