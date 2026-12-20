/** 20 messy real-world header rows with the mapping a careful person would choose (key -> header position; absent = left unmapped). */
import type { ImportKind } from "@/server/import-kinds";
export type Messy = { id: string; kind: ImportKind; header: string[]; expect: Record<string, number>; sample?: string[][] };

export const MESSY: Messy[] = [
  { id: "s01-plain", kind: "students", header: ["Student Name", "Mobile", "Parent Name", "Parent Mobile", "Class", "School"], expect: { name: 0, phone: 1, guardian_name: 2, guardian_phone: 3, class: 4, school: 5 } },
  { id: "s02-caps-star", kind: "students", header: ["STUDENT'S NAME *", "MOBILE NO.", "FATHER NAME", "FATHER MOBILE", "STANDARD"], expect: { name: 0, phone: 1, guardian_name: 2, guardian_phone: 3, class: 4 } },
  { id: "s03-sl-no-first", kind: "students", header: ["S.No", "Full Name", "Phone Number", "Guardian", "Guardian Phone", "Grade"], expect: { name: 1, phone: 2, guardian_phone: 4, class: 5 } },
  { id: "s04-optional-tags", kind: "students", header: ["Name (required)", "Mobile (required)", "Guardian Name (optional)", "Guardian Mobile (optional)"], expect: { name: 0, phone: 1, guardian_name: 2, guardian_phone: 3 } },
  { id: "s05-spaced", kind: "students", header: ["  student name ", "student phone", "parent_name", "parent_phone", "school name"], expect: { name: 0, phone: 1, guardian_name: 2, guardian_phone: 3, school: 4 } },
  { id: "s06-misspelt", kind: "students", header: ["Studnet Name", "Mobile Numbr", "Gaurdian Name", "Guardian Mobil"], expect: { name: 0, phone: 1, guardian_name: 2, guardian_phone: 3 } },
  { id: "s07-values-phone", kind: "students", header: ["Student name", "Contact", "Class"], expect: { name: 0, phone: 1, class: 2 }, sample: [["A B", "9876500001", "10"], ["C D", "9876500002", "9"], ["E F", "+91 98765 00003", "10"], ["G H", "09876500004", "8"]] },
  { id: "s08-extra-cols", kind: "students", header: ["Roll", "Remarks", "Name", "Mobile", "Admission Date"], expect: { name: 2, phone: 3 } },
  { id: "s09-hyphens", kind: "students", header: ["Student-Name", "Mobile-Number", "Parent-Name", "Parent-Mobile"], expect: { name: 0, phone: 1, guardian_name: 2, guardian_phone: 3 } },
  { id: "b01-plain", kind: "batches", header: ["Batch Name", "Programme", "Timing", "Start Date", "End Date", "Seats"], expect: { name: 0, programme: 1, timing: 2, start_date: 3, end_date: 4, capacity: 5 } },
  { id: "b02-aliases", kind: "batches", header: ["Batch", "Course", "Teachers", "Fee Plan Name"], expect: { name: 0, programme: 1, teacher_phones: 2, fee_plan: 3 } },
  { id: "b03-caps", kind: "batches", header: ["BATCH NAME", "PROGRAM", "START", "END", "SEATS *"], expect: { name: 0, programme: 1, start_date: 2, end_date: 3, capacity: 4 } },
  { id: "e01-plain", kind: "enrolments", header: ["Student Mobile", "Student Name", "Batch", "Joined On", "Fee Plan", "Discount (rupees)", "Discount Reason"], expect: { student_phone: 0, student_name: 1, batch: 2, joined_on: 3, fee_plan: 4, discount: 5, discount_reason: 6 } },
  { id: "e02-short", kind: "enrolments", header: ["Phone", "Name", "Batch Name", "Join Date"], expect: { student_phone: 0, student_name: 1, batch: 2, joined_on: 3 } },
  { id: "e03-noisy", kind: "enrolments", header: ["Sr", "Mobile No", "Batch", "Discount Rupees", "Discount Reason"], expect: { student_phone: 1, batch: 2, discount: 3, discount_reason: 4 } },
  { id: "t01-plain", kind: "timetable", header: ["Batch", "Day", "Start", "End", "Room", "Teacher Mobile", "Subject"], expect: { batch: 0, weekday: 1, start: 2, end: 3, room: 4, teacher_phone: 5, subject: 6 } },
  { id: "t02-times", kind: "timetable", header: ["Batch Name", "Day", "Start Time", "End Time", "Room"], expect: { batch: 0, weekday: 1, start: 2, end: 3, room: 4 } },
  { id: "t03-from-to", kind: "timetable", header: ["batch", "day", "from", "to", "teacher"], expect: { batch: 0, weekday: 1, start: 2, end: 3, teacher_phone: 4 } },
  { id: "t04-caps", kind: "timetable", header: ["BATCH", "DAY *", "START *", "END *", "SUBJECT"], expect: { batch: 0, weekday: 1, start: 2, end: 3, subject: 4 } },
  { id: "t05-spaced", kind: "timetable", header: [" Batch ", " Day ", " Start Time ", " End Time "], expect: { batch: 0, weekday: 1, start: 2, end: 3 } },
];
