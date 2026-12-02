/**
 * Message catalogue. All UI strings that appear in the shell go through t() so the Hindi
 * catalogue (phase 7) is a data change, not a refactor. Only English exists today.
 */
export type Locale = "en" | "hi";

const en = {
  "app.name": "Gaurav Classes",
  "app.tagline": "Coaching centre management",
  "nav.dashboard": "Dashboard",
  "nav.branches": "Branches",
  "nav.staff": "Staff",
  "nav.audit": "Audit log",
  "nav.programmes": "Programmes",
  "nav.batches": "Batches",
  "nav.students": "Students",
  "nav.admissions": "Admissions",
  "nav.fees": "Fees",
  "nav.attendance": "Attendance",
  "nav.timetable": "Timetable",
  "nav.content": "Content",
  "nav.learn": "My learning",
  "nav.section.academic": "Academics",
  "nav.section.money": "Fees and money",
  "register.title": "Request admission",
  "register.subtitle": "Tell us about the student. The centre reviews every request and calls you to confirm.",
  "register.back": "Staff sign in",
  "nav.portal": "My portal",
  "nav.section.manage": "Manage",
  "nav.section.system": "System",
  "header.allBranches": "All branches",
  "header.signOut": "Sign out",
  "login.title": "Welcome back",
  "login.subtitle": "Sign in with your registered mobile number or email.",
  "login.identifier": "Mobile number or email",
  "login.password": "Password",
  "login.submit": "Sign in",
  "login.demoNote": "Demo mode: fictional data that resets on restart.",
  "forbidden.title": "You do not have access to this page",
  "forbidden.body": "Your role does not include this area. Go back to your home page.",
} as const;

export type MessageKey = keyof typeof en;
const catalogues: Record<Locale, Partial<Record<MessageKey, string>>> = { en, hi: {} };

export function t(key: MessageKey, locale: Locale = "en"): string {
  return catalogues[locale][key] ?? en[key];
}
