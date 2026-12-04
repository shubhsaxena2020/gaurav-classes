import { test, expect, type Page } from "@playwright/test";
import { ACCOUNTS, expectNoHorizontalScroll, loginAs } from "./helpers";

// Phase G: CSV bulk import. Runs on the demo database of the local production build (never the live one).
const deployed = (process.env.E2E_BASE_URL ?? "").includes("vercel.app");
const run = Date.now().toString().slice(-6);
// Phones that no demo row uses: 94 + run-specific digits.
const ph = (i: number) => `94${run}${String(i).padStart(2, "0")}`;

const file = (name: string, text: string) => ({ name, mimeType: "text/csv", buffer: Buffer.from(text, "utf8") });

async function upload(page: Page, kind: string, branch: string, f: ReturnType<typeof file>) {
  await page.goto("/imports");
  await page.getByTestId("import-kind").selectOption(kind);
  await page.getByTestId("import-branch").selectOption({ label: branch });
  await page.getByTestId("import-file").setInputFiles(f);
  await page.getByTestId("upload-submit").click();
}

test.describe("phase G: CSV import", () => {
  test.skip(deployed, "phase G is not deployed");

  test("students: dry run with row numbers, error download, confirm, progress, result, re-import adds nothing", async ({ page }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    await page.getByText(/^More \(\d+\)$/).click(); // R4a: Import is under "More"
    await page.getByRole("link", { name: "Import from CSV" }).first().click();
    await expect(page).toHaveURL(/\/imports$/);
    await expect(page.getByTestId("import-limits")).toContainText("4 MB");
    await expect(page.getByTestId("import-limits")).toContainText("10,000");
    await expectNoHorizontalScroll(page);

    // The template is a CSV that opens in Excel (BOM) with the expected columns.
    const tpl = await page.request.get("/api/imports/template/students");
    expect(tpl.status()).toBe(200);
    const tplText = await tpl.text();
    expect(tplText.startsWith("﻿name,phone,guardian_name,guardian_phone,class,school")).toBe(true);

    const csvText = "﻿" + [
      "Student Name,Mobile Number,Parent Name,Parent Phone,Class,School",
      `"Gupta, Riya ${run}",+91 ${ph(1).slice(0, 5)} ${ph(1).slice(5)},Mr Gupta,0${ph(2)},10th,"St. ""Anne"" School"`,
      `Mohit ${run},${ph(3)},,,9th,`,
      `X,${ph(4)},,,,`,
      `Bad Phone ${run},12345,,,,`,
      `Priya ${run},${ph(5)},,,,`,
      "",
    ].join("\r\n");
    await upload(page, "students", "Geeta Nagar", file("students.csv", csvText));
    await expect(page).toHaveURL(/\/imports\/[0-9a-f-]{36}$/);
    const url = page.url();
    await expect(page.getByTestId("dry-run-note")).toContainText("nothing has been saved");
    await expect(page.getByTestId("stat-total")).toContainText("5");
    await expect(page.getByTestId("stat-new")).toContainText("3");
    await expect(page.getByTestId("stat-error")).toContainText("2");
    const problems = page.getByTestId("problem-table");
    await expect(problems).toContainText("4"); // row 4 is "X"
    await expect(problems).toContainText("5"); // row 5 is the bad phone
    await expect(problems).toContainText("at least 2 letters");
    await expect(problems).toContainText("Not a valid 10-digit mobile number");

    const rep = await page.request.get(`${url.replace(/\/imports\//, "/api/imports/")}/errors`);
    expect(rep.status()).toBe(200);
    const repText = await rep.text();
    expect(repText).toContain("row,column,reason,name,phone");
    expect(repText).toContain("4,name,");
    expect(repText).toContain("5,phone,");

    // Nothing is saved before the confirm.
    await page.goto(`/students?q=${encodeURIComponent("Mohit " + run)}`);
    await expect(page.getByText(`Mohit ${run}`)).toHaveCount(0);
    await page.goto(url);
    await page.getByTestId("confirm-import").click();
    await expect(page.getByTestId("import-result")).toBeVisible({ timeout: 45_000 });
    await expect(page.getByTestId("res-created")).toContainText("3");
    await expect(page.getByTestId("res-rejected")).toContainText("2");

    await page.goto(`/students?q=${encodeURIComponent("Mohit " + run)}`);
    await expect(page.getByText(`Mohit ${run}`).first()).toBeVisible();
    await page.goto(`/students?q=${encodeURIComponent("Riya " + run)}`);
    await expect(page.getByText(`Gupta, Riya ${run}`).first()).toBeVisible();

    // The same file again: everything good is "already there", nothing can be confirmed.
    await upload(page, "students", "Geeta Nagar", file("students.csv", csvText));
    await expect(page.getByTestId("stat-new")).toContainText("0");
    await expect(page.getByTestId("stat-exists")).toContainText("3");
    await expect(page.getByTestId("confirm-import")).toBeDisabled();
    await expectNoHorizontalScroll(page);
  });

  test("a bad file is refused with a message, nothing is created", async ({ page }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    await upload(page, "students", "Geeta Nagar", file("nophone.csv", "name,school\r\nSomeone,DAV\r\n"));
    await expect(page.locator("p[role=alert]")).toContainText('no "phone" column');
    await expect(page).toHaveURL(/\/imports$/);
  });

  test("timetable: clashes are rejected, the file cannot be confirmed, nothing is applied", async ({ page }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    // "Class 10 Morning" already meets Mon 07:00-09:00 in Room A with the demo maths teacher.
    await upload(page, "timetable", "Geeta Nagar", file("tt.csv", ["batch,day,start,end,room,teacher_phone", "Class 10 Morning,Mon,08:00,09:00,,", "Class 10 Morning,Sun,10:00,11:00,,", "Class 9 Foundation,Mon,17:30,18:30,Room B,"].join("\r\n")));
    await expect(page.getByTestId("stat-new")).toContainText("1");
    await expect(page.getByTestId("stat-error")).toContainText("2");
    await expect(page.getByTestId("problem-table")).toContainText("Clash");
    await expect(page.getByTestId("strict-note")).toContainText("all or nothing");
    await expect(page.getByTestId("confirm-import")).toBeDisabled();
    await expect(page.getByTestId("download-errors")).toBeVisible();
    await page.getByTestId("cancel-import").click();
    await expect(page).toHaveURL(/\/imports$/);
  });

  test("branch isolation and permissions", async ({ page, browser }) => {
    await loginAs(page, ACCOUNTS.adminGeeta);
    await upload(page, "students", "Geeta Nagar", file("iso.csv", `name,phone\r\nIsolated ${run},${ph(20)}\r\n`));
    const url = page.url();
    const id = url.split("/").pop()!;
    // The branch picker of a branch admin lists only their own branch.
    await page.goto("/imports");
    await expect(page.getByTestId("import-branch").locator("option")).toHaveCount(1);

    const other = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    const k = await other.newPage();
    await loginAs(k, ACCOUNTS.adminKalyanpur);
    const res = await k.goto(`/imports/${id}`);
    expect(res?.status()).toBe(404);
    expect((await k.request.get(`/api/imports/${id}/errors`)).status()).toBe(404);
    await k.goto("/imports");
    await expect(k.getByTestId("import-branch").locator("option")).toHaveCount(1);
    await expect(k.getByTestId("import-branch")).toContainText("Kalyanpur");
    await other.close();

    for (const who of [ACCOUNTS.teacher, ACCOUNTS.student, ACCOUNTS.parent]) {
      const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
      const p = await ctx.newPage();
      await loginAs(p, who);
      await p.goto("/imports");
      await expect(p).not.toHaveURL(/\/imports$/);
      expect((await p.request.get("/api/imports/template/students", { maxRedirects: 0 })).status()).toBe(403);
      expect((await p.request.get(`/api/imports/${id}/errors`, { maxRedirects: 0 })).status()).toBe(403);
      await ctx.close();
    }
    const anon = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    const a = await anon.newPage();
    await a.goto("/imports");
    await expect(a).toHaveURL(/\/login/);
    await anon.close();
  });
});
