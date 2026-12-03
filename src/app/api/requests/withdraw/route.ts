import type { NextRequest } from "next/server";
import { can } from "@/lib/permissions";
import { AuthzError } from "@/lib/errors";
import { clientIpOf, field, handleRequestForm } from "@/lib/request-route";
import { withdrawRequest } from "@/server/requests";

/** The requester takes back a request that is still waiting. The query checks the id against the session's own user, so someone else's id matches nothing. */
export async function POST(req: NextRequest) {
  return handleRequestForm(req, "/requests", async (user, fd, db) => {
    if (!can(user.role, "requests.make")) throw new AuthzError();
    await withdrawRequest(db, { id: user.id, name: user.name, role: user.role }, field(fd, "id"), clientIpOf(req));
    return { notice: "Request withdrawn." };
  });
}
