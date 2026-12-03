import { formatDateTime } from "@/lib/format";
import { Badge } from "@/components/ui";
import { KIND_LABEL, STATUS_LABEL, subjectLine, type RequestKind, type RequestRow, type RequestStatus } from "@/server/requests";

const TONE: Record<RequestStatus, "warn" | "ok" | "bad" | "neutral" | "brand"> = { pending: "warn", approved: "ok", rejected: "bad", withdrawn: "neutral", closed: "brand" };

/** A grievance is "open" and "closed"; the other kinds are pending / approved / rejected. */
export const statusText = (kind: RequestKind, status: RequestStatus) => (kind === "grievance" && status === "pending" ? "Open" : kind === "certificate" && status === "approved" ? "Issued" : STATUS_LABEL[status]);

export function StatusBadge({ kind, status }: { kind: RequestKind; status: RequestStatus }) {
  return (
    <Badge tone={TONE[status]} data-testid="request-status">
      {statusText(kind, status)}
    </Badge>
  );
}

/** What was approved in plain words, from the stored result (so the requester sees what really changed). */
export function resultText(r: RequestRow): string {
  const x = r.result as Record<string, number | string>;
  if (r.status !== "approved") return "";
  if (r.kind === "leave" && typeof x.changed === "number") {
    const parts = [`${x.changed} marked absent ${x.changed === 1 ? "class was" : "classes were"} changed to ${r.subtype === "medical" ? "medical leave" : "leave"}`];
    if (x.notHeld) parts.push(`${x.notHeld} cancelled or moved ${x.notHeld === 1 ? "class needs" : "classes need"} nothing`);
    parts.push("classes not marked yet will start as on leave");
    return parts.join("; ") + ".";
  }
  if (r.kind === "correction" && typeof x.to === "string") return `The mark was changed from ${x.from} to ${x.to}.`;
  return "";
}

/** One request as a card body, for both the requester's list and the staff queue. */
export function RequestSummary({ r, showStudent = true, showRequester = false }: { r: RequestRow; showStudent?: boolean; showRequester?: boolean }) {
  const done = resultText(r);
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Badge tone="brand">{KIND_LABEL[r.kind]}</Badge>
        <StatusBadge kind={r.kind} status={r.status} />
        {showStudent && <span className="text-xs font-semibold text-muted">{r.studentName}</span>}
      </div>
      <p className="mt-1 break-words text-sm font-extrabold">{subjectLine(r)}</p>
      {r.reason && <p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-muted">{r.reason}</p>}
      {r.note && <p className="mt-0.5 break-words text-xs text-muted">Note: {r.note}</p>}
      <p className="mt-1 text-xs text-muted">
        Sent {formatDateTime(r.createdAt)}
        {showRequester && r.requestedByName ? ` by ${r.requestedByName}` : ""}
      </p>
      {r.decidedAt && (
        <div className="mt-2 rounded-lg bg-background px-3 py-2 text-sm" data-testid="request-decision">
          <p className="text-xs font-semibold text-muted">
            {r.kind === "grievance" ? "Reply" : "Decision"} from {r.decidedByName || "the centre"}, {formatDateTime(r.decidedAt)}
          </p>
          {r.decisionNote && <p className="mt-0.5 whitespace-pre-wrap break-words">{r.decisionNote}</p>}
          {done && <p className="mt-0.5 text-xs text-muted">{done}</p>}
        </div>
      )}
    </div>
  );
}

/** The result of the last form post: a green notice or a red error from the query string (React escapes it). */
export function Flash({ notice, error }: { notice?: string; error?: string }) {
  if (error)
    return (
      <p role="alert" className="mb-4 rounded-lg bg-bad-tint px-3 py-2 text-sm font-medium text-bad" data-testid="flash-error">
        {error.slice(0, 240)}
      </p>
    );
  if (notice)
    return (
      <p role="status" className="mb-4 rounded-lg bg-ok-tint px-3 py-2 text-sm font-medium text-ok" data-testid="flash-notice">
        {notice.slice(0, 240)}
      </p>
    );
  return null;
}
