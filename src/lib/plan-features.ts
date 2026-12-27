export const labels = { ready: "Working now", needs: "Needs input", empty: "Not started" };
export type State = keyof typeof labels;
type Feature = {
  name: string;
  href?: string;
  who: string;
  description: string;
  missing?: string;
  state: State;
};

const admin = "Owner and centre admins";
const staff = "Teachers and admins";
const family = "Students and parents";
const all = "Staff and families";

function item(name: string, href: string, who: string, description: string, missing?: string): Feature {
  return { name, href, who, description, missing, state: missing ? "needs" : "ready" };
}
function gap(name: string, who: string, description: string, missing: string): Feature {
  return { name, who, description, missing, state: "empty" };
}

export const areas = [
  { name: "Centre", items: [
    item("Daily dashboard", "/dashboard", admin, "See today’s classes, collections and unpaid fees in one place."),
    item("Centre details", "/centre", "Owner", "Set the address, phone number and receipt prefix.", "Confirm the address and how to number receipts."),
    item("Sign-in and roles", "/account", all, "Each person signs in and sees the pages their role allows."),
    item("Password changes", "/account", all, "Change your own password and sign out other sessions."),
    item("Staff accounts", "/staff", admin, "Create, disable or reset staff logins.", "Confirm staff roles and who may handle money."),
    item("Change history", "/audit", admin, "Check who changed a record and when."),
    item("Teacher dashboard", "/timetable", "Teachers", "Teachers see their classes and work for the day.", "Assign teachers to batches. Sign in as a teacher to see their home page."),
    item("Contact cards", "/contacts", all, "Families can find the centre and its main contacts.", "Confirm phone numbers and who takes calls."),
  ] },
  { name: "Admissions", items: [
    item("Admission form", "/register", "New families", "Families can request admission before they have a login."),
    item("Admission decisions", "/admissions", admin, "Review a request and approve or decline it."),
    item("Student register", "/students", admin, "Find and edit students with a warning for repeated phone numbers."),
    item("Batch enrolment", "/students", admin, "Open a student to add them to a batch or end an enrolment."),
    item("Student logins", "/students", admin, "Open a student to issue a login or reset access."),
    item("Parent links", "/students", admin, "Link a parent to the right children from each student record."),
    item("Courses and subjects", "/programmes", "Owner", "List the courses and subjects taught at the centre.", "Confirm the exams and subjects you teach."),
    item("Batch setup", "/batches", admin, "Set teachers, dates, times and seats for each batch.", "Provide the batch list, start dates and seat limits."),
  ] },
  { name: "Fees", items: [
    item("Fee plans", "/fees/plans", admin, "Split a course fee into dated instalments.", "Confirm fees, first payment and gaps between instalments."),
    item("Discounts", "/students", admin, "Record a discount and reason when assigning fees.", "Agree limits and who approves each discount."),
    item("GST on fees", "/fees/plans/new", admin, "Add GST after the discount on a fee plan.", "Ask your accountant whether GST applies and at what rate."),
    item("Record payments", "/fees/collect", admin, "Record cash, UPI, bank or cheque payments after checking the money arrived."),
    item("UPI QR", "/fees/collect", "Fee staff and families", "Show a QR code for the amount due.", "Verify the centre’s UPI setup separately. A person must check every payment."),
    item("Fee receipts", "/fees/payments", admin, "Print a numbered receipt for each payment."),
    item("Fee ledger", "/fees", admin, "Review instalments, payments and the remaining balance."),
    item("Dues and reminders", "/fees/dues", admin, "See overdue amounts and open a WhatsApp reminder to send by hand."),
  ] },
  { name: "Sales and cash", items: [
    item("Refunds", "/fees", admin, "Open a fee ledger to record a refund and its reason."),
    item("Cash close", "/fees/close", admin, "Compare cash with the register and close the day until an owner reopens it."),
    item("Study store", "/products", "Staff and families", "List study materials for families to order.", "Confirm titles, formats, prices and stock."),
    item("Orders", "/orders", admin, "Check payments and track orders through pickup or delivery."),
    item("Bill maker", "/bills", admin, "Prepare and print a bill with its items and payments.", "Confirm the legal name, address, numbering and tax format with your accountant."),
    item("Bill sharing", "/bills/history", admin, "Open a private link for one bill or prepare a WhatsApp message for manual sending."),
    item("Stock", "/products", admin, "Track stock as items are ordered, billed or returned."),
    item("Sales reports", "/orders/reports", admin, "Review sales and download the figures for checking."),
  ] },
  { name: "Classes", items: [
    item("Weekly timetable", "/timetable", staff, "Plan regular classes and check room, teacher and batch clashes."),
    item("Class changes", "/timetable", staff, "Move or cancel a class, change rooms or arrange cover."),
    item("Holidays", "/timetable/closures", admin, "Preview which classes a closure will affect before applying it."),
    item("Bulk changes", "/timetable/bulk", admin, "Preview a time or teacher change across several classes."),
    item("Calendar", "/calendar", all, "See classes and events by month or week."),
    item("Class attendance", "/attendance", staff, "Mark attendance separately for each class and correct past entries."),
    item("Low attendance", "/reports?r=attendance", admin, "Find students with low monthly attendance by batch."),
    item("Class feedback", "/feedback", staff, "Review combined ratings after enough students respond."),
  ] },
  { name: "Live and online", items: [
    item("Live classroom", "/classes", "Teachers and students", "Teach on a shared board with chat, student doubts and quick polls."),
    item("Camera and microphone", "/classes", "Teachers and students", "Stream directly to up to eight students alongside the board.", "Check the camera, microphone and connection on a real phone."),
    item("Automatic attendance", "/classes", staff, "Time in class suggests who attended, then the teacher confirms the register."),
    item("Live video", "/classes", "Teachers and students", "Connect a live class to a stream or meeting.", "Choose a platform, confirm account access and test joining from a student phone."),
    item("Live dashboard", "/live", admin, "Follow classes, attendance and activity as the day unfolds."),
    item("Wall display", "/live", admin, "Choose Wall mode on the live dashboard for a large-screen view."),
    item("Lesson library", "/content", staff, "Organise lessons by chapter and schedule when students see them."),
    item("Video lessons", "/content", "Teachers and students", "Students can resume a recorded lesson where they stopped.", "Provide approved YouTube links. A watermark cannot prevent copying."),
    item("File sharing", "/content", "Teachers and students", "Students can open published files through short-lived links.", "Set up permanent file storage and check downloads."),
    item("Shared notes", "/notes", "Students and teachers", "Teachers review student notes before sharing them with a batch.", "Set up storage for uploaded notes."),
  ] },
  { name: "Tests and study", items: [
    item("Question bank", "/tests/bank", staff, "Add, edit or import questions from a CSV file."),
    item("Timed tests", "/tests", staff, "Build and publish a test with a time limit and marking rules."),
    item("Saved attempts", "/tests", "Students", "Sign in as a student to take a timed test that saves each answer."),
    item("Connection recovery", "/classes", "Teachers and students", "Keep the tab open during an outage. Test answers and live class work retry when the connection returns."),
    item("Published results", "/tests", all, "Release marks, rank and topic scores after a test closes."),
    item("Retakes", "/tests", "Students", "Repeat a released test under the same time limit and compare attempts without changing the official rank."),
    item("Mistake review", "/tests", "Students", "Compare pace and penalties, then revisit wrong and skipped questions after 1, 3 and 7 days."),
    item("Class review", "/tests", staff, "See frequently missed questions and the five lowest scores. Put a question on the next live whiteboard."),
    item("Homework", "/homework", all, "Teachers set homework and families mark it complete."),
    item("Syllabus coverage", "/syllabus", staff, "Plan topics and mark what each batch has covered."),
    item("Teacher remarks", "/remarks", staff, "Add and review comments on a student’s work."),
    item("Exam sample data", "/programmes", staff, "The exam demo includes sample batches and checked practice questions.", "Confirm the course list before replacing sample records."),
  ] },
  { name: "Families", items: [
    item("Family home", "/students", family, "Families see the linked student’s classes, tests and fee balance.", "Check family links in Students. Choose a student or parent login to see Home."),
    item("Fee statements", "/students", family, "Families see their own receipts, instalments and balance."),
    item("Progress history", "/remarks", all, "Track a student’s attendance and published scores over time."),
    item("Leave and corrections", "/approvals", all, "Families can request leave or an attendance correction for staff to review."),
    item("Certificates", "/approvals", all, "Families can print an approved certificate."),
    item("Complaints", "/approvals", all, "Families can submit a complaint or withdraw a pending request."),
    item("Document checks", "/documents", "Families and admins", "Families upload documents for staff to verify.", "Agree on retention and set up file storage."),
    item("Phone web app", "/offline.html", all, "Save the web app to a phone and see a notice if the connection drops."),
  ] },
  { name: "Notices and site", items: [
    item("Announcements", "/announcements", staff, "Publish a notice for the centre or a batch."),
    item("Sent notices", "/notifications", staff, "Check which families still need to be informed."),
    item("WhatsApp lists", "/announcements/whatsapp", staff, "Prepare a message and open each family’s chat to send it yourself."),
    item("Phone alerts", "/inbox/alerts", all, "People can opt in to alerts on a supported device.", "Set up push delivery and test it on a phone."),
    item("Public results", "/wins", admin, "Choose which achievements and names appear publicly.", "Check the result and written permission before publication."),
    item("3D public website", "/register", "New families", "The public admission form is open. The replacement website is still in progress.", "Review the new site and confirm the photos, domain and centre details."),
  ] },
  { name: "Records", items: [
    item("Reports", "/reports", admin, "Compare collections, unpaid fees, attendance and test results."),
    item("Report downloads", "/reports", admin, "Download report data for checking in a spreadsheet."),
    item("Register import", "/imports", admin, "Preview student, batch, enrolment and timetable files before importing.", "Agree on the register headings and who checks the list."),
    item("Database backup", "/backup", "Owner", "Download a copy of the database without passwords or uploaded files."),
    item("Recovery", "/backup", "Owner and maintainer", "A maintainer can restore records into an empty database.", "Choose a backup owner, save files separately and test restoring access."),
    item("System status", "/system", "Owner", "Check background work and service health."),
  ] },
  { name: "AI helpers", items: [
    item("Controls and history", "/ai", admin, "Switch helpers on or off and review past use."),
    item("Reminder drafts", "/fees/reminders", admin, "Draft a fee reminder for a person to check and send.", "Approve an AI account, spending limit and wording."),
    item("Question drafts", "/tests/ai", staff, "Review suggested questions before adding them to the bank.", "Approve an AI account and choose a reviewer."),
    item("Paper generator", "/tests/generator", staff, "Draft a test paper for a teacher to check and print.", "Agree on source material, account costs and teacher review."),
    item("Staff assistant", "/assistant", staff, "Ask about records and confirm supported changes before they happen.", "Approve the AI service and how staff may use it."),
    item("Student question helper", "/study", family, "Explain a doubt, review released progress and save private revision work.", "Enable the assistant and review the sample answers."),
    item("Owner brief", "/brief", "Owner", "Review daily follow-ups and confirm individual inbox reminders.", "Enable the assistant and configure the daily job."),
    item("Admission questions", "/register", "Visitors", "Explore exams and review an admission request before sending it.", "Confirm the public details and enable the assistant."),
    item("Class recap", "/classes", staff, "Draft a summary and five questions from typed board notes and chat.", "Enable the assistant and review each draft."),
  ] },
  { name: "Not built yet: access", items: [
    gap("Two-step sign-in", "Staff", "A second check would protect staff logins.", "Choose and build a second sign-in step."),
    gap("Consent and deletion", "Families and admins", "Families could record consent and request removal of personal records.", "Agree the policy and build the full process before using real data."),
    gap("Cashier role", "Fee staff", "A cashier could collect fees without full admin access.", "Agree on the permissions and create the role."),
    gap("Old fee imports", admin, "An import could bring in past payments and opening balances.", "Plan a separate transfer and reconcile it with the register."),
    gap("Offline records", all, "Private records could be used without an internet connection.", "Keep a paper register during outages. Offline records are outside this plan."),
    gap("App store download", family, "Families could install a native app from a phone store.", "A separate app would need development. The web app works on phones."),
  ] },
  { name: "Not built yet: learning and money", items: [
    gap("Handwritten answers", "Teachers and students", "Teachers could mark uploaded handwritten answers.", "Build uploads and manual marking for tests."),
    gap("Lesson transcripts", "Teachers and students", "Students could read a written version of a video lesson.", "Agree on transcription and teacher review."),
    gap("Automatic WhatsApp", all, "A service could send notices automatically.", "Outside this plan. A person sends each message."),
    gap("Automatic payments", "Families and admins", "A gateway could confirm a payment automatically.", "Outside this plan. Staff check the bank or UPI app."),
  ] },
];

export function countFeatures(rows: typeof areas) {
  const counts = { ready: 0, needs: 0, empty: 0, total: 0 };
  for (const row of rows) for (const feature of row.items) {
    counts[feature.state]++;
    counts.total++;
  }
  return counts;
}
