import type { NextRequest } from "next/server";
import { can } from "@/lib/permissions";
import { AuthzError } from "@/lib/errors";
import { clientIpOf, field, handleRequestForm } from "@/lib/request-route";
import { makeScope } from "@/server/scope";
import { decideRequest } from "@/server/requests";

/** Approve, reject or close a request. The scope comes from the session; visibility and the teacher rules are enforced in decideRequest. */
export async function POST(req: NextRequest) {
  return handleRequestForm(req, "/approvals", async (user, fd, db) => {
    if (!can(user.role, "requests.decide")) throw new AuthzError();
    const res = await decideRequest(db, makeScope(user), field(fd, "id"), { action: field(fd, "action"), note: field(fd, "note") }, clientIpOf(req));
    const word = res.status === "approved" ? "approved" : res.status === "rejected" ? "not approved" : "answered and closed";
    return { notice: `Request ${word}. The requester has been told.` };
  });
}
