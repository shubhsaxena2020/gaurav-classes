import type { NextRequest } from "next/server";
import { AuthzError } from "@/lib/errors";
import { field, handleRequestForm } from "@/lib/request-route";
import { studentContext } from "@/server/access";
import { submitFeedback } from "@/server/feedback";

/**
 * A student rates a class they attended, from a plain form on the home screen. Only a student login rates (a parent sees nothing to rate); the rules
 * (48 hours, attended, once) are in src/server/feedback.ts and answered as a message on the page they came from.
 */
export async function POST(req: NextRequest) {
  return handleRequestForm(req, "/home", async (user, fd, db) => {
    if (user.role !== "student") throw new AuthzError();
    const ctx = await studentContext(db, user.id);
    if (!ctx) throw new AuthzError();
    await submitFeedback(db, ctx, { sheetId: field(fd, "sheetId"), rating: Number(field(fd, "rating")), comment: field(fd, "comment") });
    return { notice: "Thank you. Your rating was sent without your name." };
  });
}
