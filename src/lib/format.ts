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
