import type { NextRequest } from "next/server";
import { can } from "@/lib/permissions";
import { AuthzError } from "@/lib/errors";
import { clientIpOf, field, handleRequestForm } from "@/lib/request-route";
import { createCertificateRequest, createCorrectionRequest, createGrievance, createLeaveRequest } from "@/server/requests";

/** A student or parent sends a request. `kind` picks the form; the child comes from the form but is checked against the parent's links. */
export async function POST(req: NextRequest) {
  return handleRequestForm(req, "/requests", async (user, fd, db) => {
    if (!can(user.role, "requests.make")) throw new AuthzError();
    const who = { id: user.id, name: user.name, role: user.role };
    const childId = field(fd, "child") || null;
    const ip = clientIpOf(req);
    switch (field(fd, "kind")) {
      case "leave":
        await createLeaveRequest(db, who, { childId, from: field(fd, "from"), to: field(fd, "to"), kind: field(fd, "leaveKind"), reason: field(fd, "reason"), note: field(fd, "note") }, ip);
        return { notice: "Leave request sent. You will get a reply in your inbox." };
      case "correction":
        await createCorrectionRequest(db, who, { childId, sheetId: field(fd, "sheetId"), to: field(fd, "to"), reason: field(fd, "reason") }, ip);
        return { notice: "Correction request sent. You will get a reply in your inbox." };
      case "certificate":
        await createCertificateRequest(db, who, { childId, type: field(fd, "type"), purpose: field(fd, "purpose") }, ip);
        return { notice: "Certificate request sent. It shows here once the centre has issued it." };
      case "grievance":
        await createGrievance(db, who, { childId, category: field(fd, "category"), text: field(fd, "text") }, ip);
        return { notice: "Your complaint was sent. The centre will reply here." };
      default:
        throw new AuthzError("Choose what you want to ask for.");
    }
  });
}
