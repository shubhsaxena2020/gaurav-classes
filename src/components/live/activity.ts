import type { EventRow } from "./feed";
import { formatINR } from "@/lib/money";

export function activityText(e: EventRow, wall: boolean) {
  const p = e.payload;
  const name = wall ? p.name?.trim().split(/\s+/)[0] : p.name;
  const amount = !wall && p.paise != null ? " " + formatINR(p.paise) : "";
  let line: string;
  let detail = p.batch;
  switch (e.kind) {
    case "payment_recorded": line = name ? name + " paid" + amount : "Payment recorded" + amount; break;
    case "refund_recorded": line = name ? name + " received a refund" + amount : "Refund recorded" + amount; break;
    case "attendance_saved":
      line = p.total != null ? p.present + " of " + p.total + " present" : "Attendance saved";
      detail = [p.batch, name && "Saved by " + name].filter(Boolean).join(" · ");
      break;
    case "student_added": line = name ? name + " enrolled" : "Student added"; break;
    case "viewer_joined": line = (name || "Student") + " joined a class"; break;
    case "admission_requested": line = "New admission request" + (!wall && name ? " from " + name : ""); break;
    case "test_submitted": line = (name || "Student") + " submitted " + (!wall && p.title || "a test"); break;
    case "notice_posted": line = "Notice posted"; detail = !wall && p.title || p.batch || "Centre announcement"; break;
    case "class_started": line = "Class started"; break;
    case "class_ended": line = "Class ended"; break;
    case "class_planned": line = "Class scheduled"; break;
    case "class_cancelled": line = "Class cancelled"; break;
    case "class_moved": line = "Class moved"; break;
    case "order_placed": line = "Order placed"; break;
    case "bill_paid": line = "Bill paid"; break;
    default: line = "Centre update";
  }
  if (!wall && e.kind.startsWith("class_") && p.title) line += " · " + p.title;
  return { line, detail };
}

export function recentEvents(events: EventRow[], incoming: EventRow[]) {
  const unique = new Map([...events, ...incoming].map(e => [e.id, e]));
  return [...unique.values()].sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt) || b.id - a.id).slice(0, 12);
}
