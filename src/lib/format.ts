const ACTION_LABELS: Record<string, string> = {
  "auth.login": "Signed in",
  "auth.logout": "Signed out",
  "auth.login_failed": "Failed sign-in",
  "auth.login_locked": "Sign-in blocked (locked)",
  "auth.account_locked": "Account locked",
  "branch.create": "Branch created",
  "branch.update": "Branch updated",
  "branch.activate": "Branch activated",
  "branch.deactivate": "Branch deactivated",
  "staff.create": "Staff member added",
  "staff.update": "Staff member updated",
  "staff.activate": "Staff member activated",
  "staff.deactivate": "Staff member deactivated",
  "staff.password_reset": "Password reset",
  "programme.create": "Programme added",
  "programme.update": "Programme updated",
  "programme.activate": "Programme activated",
  "programme.deactivate": "Programme deactivated",
  "subject.create": "Subject added",
  "subject.remove": "Subject removed",
  "batch.create": "Batch created",
  "batch.update": "Batch updated",
  "batch.activate": "Batch reopened",
  "batch.deactivate": "Batch closed",
  "student.create": "Student added",
  "student.update": "Student updated",
  "student.activate": "Student reactivated",
  "student.deactivate": "Student deactivated",
  "enrolment.create": "Student enrolled",
  "enrolment.status": "Enrolment status changed",
  "enrolment.fee": "Fee assigned",
  "request.submit": "Admission request received",
  "request.approve": "Admission approved",
  "request.reject": "Admission rejected",
  "feeplan.create": "Fee plan created",
  "feeplan.update": "Fee plan updated",
  "feeplan.activate": "Fee plan switched on",
  "feeplan.deactivate": "Fee plan switched off",
  "payment.record": "Payment recorded",
  "payment.refund": "Refund recorded",
  "cash.close": "Cash day closed",
  "cash.reopen": "Cash day reopened",
  "question.create": "Question added",
  "question.import": "Questions imported",
  "question.remove": "Question removed",
  "question.update": "Question edited",
  "test.create": "Test created",
  "test.update": "Draft test edited",
  "test.publish": "Test published",
  "test.unpublish": "Test hidden",
  "test.remove": "Test deleted",
  "test.results_publish": "Test results published",
  "test.results_hide": "Test results hidden",
  "attempt.start": "Test attempt started",
  "attempt.submit": "Test attempt submitted",
  "student.login_issue": "Student login created",
  "student.password_reset": "Student password reset",
  "backup.export": "Backup downloaded",
  "parent.link": "Parent linked to student",
  "parent.unlink": "Parent unlinked from student",
  "announcement.create": "Announcement posted",
  "announcement.remove": "Announcement removed",
  "note.upload": "Student note uploaded",
  "note.request_share": "Student asked to share a note",
  "note.make_private": "Student note made private",
  "note.remove": "Student note deleted",
  "note.approve": "Student note shared with batch",
  "note.reject": "Student note not approved",
  "report.export": "Report exported",
  "ai.switch": "AI switch changed",
  "ai.fee_reminders": "Fee-reminder drafts written",
  "ai.mcq_generate": "Question drafts generated",
  "ai.draft.approve": "AI question approved",
  "ai.draft.reject": "AI question rejected",
};

export const actionLabel = (a: string) => ACTION_LABELS[a] ?? a;

export function timeAgo(d: Date, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - d.getTime()) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

export function formatDateTime(d: Date): string {
  return new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(d);
}
