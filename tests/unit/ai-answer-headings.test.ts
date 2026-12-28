import { expect, test } from "vitest";
import { checkNumbers } from "@/server/ai/agent/answer";

const evidence = "Course fee ₹12,000; paid ₹5,000; balance ₹7,000\nAttendance October 100% 29 present; December 89.3% 25 present 3 absent";
const answer = [
  "## Student report", "", "### Fees", "- **Paid:** ₹5,000", "- **Balance:** ₹7,000", "",
  "### Refunds", "- **Refunded:** ₹4,321", "",
  "### Attendance", "", "| Month | Present | Rate |", "| --- | ---: | ---: |", "| October | 29 | 100% |", "| December | 25 | 89.3% |", "",
  "Next steps:", "- Ask about the balance.",
].join("\n");

test("an unproven figure costs its own line, not the headings and table headers of the rest", () => {
  const { text, unknown } = checkNumbers(answer, evidence);
  expect(unknown).toHaveLength(1);
  expect(text).not.toContain("4,321");
  expect(text).not.toContain("### Refunds");
  for (const kept of ["## Student report", "### Fees", "### Attendance", "| Month | Present | Rate |\n| --- | ---: | ---: |\n| October", "Next steps:\n- Ask"])
    expect(text).toContain(kept);
});

test("a table without rows and a last heading without text are removed", () => {
  const { text } = checkNumbers("### Fees\n- Paid: ₹5,000\n\n### Refunds\n\n| Date | Amount |\n| --- | --- |\n| Monday | ₹4,321 |", evidence);
  expect(text).toBe("### Fees\n- Paid: ₹5,000");
});
