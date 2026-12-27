import { expect, test } from "@playwright/test";
import { centre, exams } from "../../src/components/intro/centre";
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

test("contact has both call links and directions, and no WhatsApp link until the number is confirmed", async ({ page }) => {
  await page.goto("/contact");
  const main = page.getByRole("main");
  for (const number of centre.phones) await expect(main.locator(`a[href="tel:+91${number}"]`)).toBeVisible();
  await expect(main.getByText(/Kanpur, call for directions/)).toBeVisible();
  await expect(main.getByRole("link", { name: /Google Maps/ })).toHaveAttribute("href", /maps\/search/);
  await expect(main.getByRole("link", { name: /WhatsApp/ })).toHaveCount(0);
  await expect(page.locator('meta[name="robots"]').first()).toHaveAttribute("content", /^index, follow/);
});

test("parents can compare exams, read answers and reach admission from home", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Main", exact: true });
  await expect(nav.getByRole("link")).toHaveText(["Courses", "Exams", "Timetable & batches", "Study material", "Results", "About", "Contact"]);
  await expect(page.locator("#courses a")).toHaveCount(8);
  await expect(page.locator("#admission li")).toHaveCount(4);
  await expect(page.locator("canvas[data-ready]")).toHaveCount(0);
  await expect(page.locator("#reviews blockquote")).toHaveCount(2);
  const data = (await page.locator('script[type="application/ld+json"]').allTextContents()).map(value => JSON.parse(value));
  expect(data.find(d => d["@type"] === "EducationalOrganization")).toMatchObject({ name: "GAURAV CLASSES", address: { addressLocality: "Kanpur" } });
  const questions = data.find(d => d["@type"] === "FAQPage").mainEntity;
  expect(questions).toHaveLength(9);
  await expect(page.locator("main details summary")).toHaveText(questions.map((q: { name: string }) => q.name));
  await page.getByRole("button", { name: "Parents", exact: true }).click();
  await expect(page.locator("#app img").first()).toHaveAttribute("src", "/screens/fees.webp");
  await page.getByRole("banner").getByRole("link", { name: "Book a free demo class" }).click();
  await expect(page.locator("#enquiry")).toBeInViewport();
  await expect(page.getByLabel("What do you need?")).toHaveValue("Free demo class");
});

test("phone navigation keeps call, class and login actions at hand @mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const dock = page.getByRole("navigation", { name: "Quick actions" });
  await expect(dock.getByRole("link")).toHaveText(["Call", "Demo class", "Login"]);
  await expect(dock.getByText("Call")).toHaveAttribute("href", "tel:+919956309638");
  await expect(dock.getByText("Login")).toHaveAttribute("href", "/login");
  await expect(page.locator("main").getByText("Book a free demo class").first()).toBeInViewport();
  await page.getByRole("button", { name: "Open menu" }).click();
  await page.getByRole("dialog", { name: "Menu" }).getByText("Timetable & batches").click();
  await expect(page).toHaveURL(/\/batches-and-timetable$/);
  await expect(page.getByText("Sample", { exact: true })).toBeVisible();
  await expect(page.locator("tbody tr")).toHaveCount(6);
  await page.locator("footer").scrollIntoViewIfNeeded();
  await expect(dock).toBeInViewport();
  await expectNoHorizontalScroll(page);
  await dock.getByText("Demo class").click();
  await expect(page.locator("#enquiry form")).toBeInViewport();
});

for (const exam of exams) {
  test(`${exam} guide links to its source and includes worked practice and an enquiry`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/courses/${exam.toLowerCase()}`);
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { name: "Eligibility" })).toBeVisible();
    await expect(main.getByRole("link", { name: /Check the official notice/ })).toHaveAttribute("href", /^https:/);
    await expect(main.locator("#exam-notice")).toHaveCount(1);
    const quiz = main.locator("section").filter({ has: page.getByRole("heading", { name: "5-question quiz" }) });
    await expect(quiz.locator("details")).toHaveCount(5);
    await quiz.locator("summary").first().click();
    await expect(quiz.locator("details[open] p")).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Exam", exact: true })).toHaveValue(exam);
    await expectNoHorizontalScroll(page);
  });
}

test("public sitemap, free sheets and permission statement", async ({ page, request }) => {
  const sitemap = await (await request.get("/sitemap.xml")).text();
  for (const path of ["/exams", "/study-material", "/results", "/contact", "/batches-and-timetable", "/faq", ...exams.map(e => "/courses/" + e.toLowerCase())]) {
    expect(sitemap).toContain(path + "</loc>");
  }
  expect(sitemap).not.toMatch(/\/(login|register|demo|dashboard)<\/loc>/);
  await page.goto("/study-material");
  await expect(page.locator("article")).toHaveCount(4);
  await page.emulateMedia({ media: "print" });
  await expect(page.getByRole("banner")).toBeHidden();
  await expect(page.locator("article").first()).toContainText("Answer");
  await page.emulateMedia({ media: "screen" });
  await page.goto("/results");
  await expect(page.getByRole("main")).toContainText("We will list selections here only with the student's permission");
  await expect(page.getByRole("main")).toContainText("4.9 on Google from 127 reviews");
});
