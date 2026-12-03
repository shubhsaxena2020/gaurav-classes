# ERP study, round 2: exhaustive read-only walk of a college ERP student view

Date: 2026-12-03. Subject: the student side of a working college ERP (PSIT College of Higher Education, Kanpur; a Bootstrap 5 "Color Admin, Material" admin template with a lot of custom PHP-style pages). Purpose: inspire the redesign of Gaurav Classes (coaching-centre management).

Rules followed: strictly read-only. Every page was opened by GET (typed URL or plain link). No form was submitted, nothing was saved, applied, paid, uploaded, marked, requested or deleted, and no feedback was sent. Forms are described by their fields only. The session was signed out at the end and a later visit to a protected URL bounced to the login page. No credentials, names, roll numbers, marks, attendance values, fee amounts, phone numbers or photos are written here; this document describes structure only. Screenshots and raw HTML are in the git-ignored `.private/erp-study2/` folder (filenames quoted below).

Method: Playwright (Chromium) at 1440x900 and a phone context at 390x844 (2x, touch, mobile). Every sidebar item, dashboard tile, tab, modal link and footer link was enumerated from the DOM, then opened. About 72 distinct pages/states were visited (list in section 1), plus 11 phone screens, sidebar/menus/dropdown states and the login page. Pages were paced 1 to 1.5 s apart.

What the first study (`docs/ERP-STUDY.md` section 1) missed is listed in section 9.

---

## 1. Sitemap (module tree)

Shell: login page; after login a left sidebar, a top bar, then the page. Base path `/Student/...`. Nearly every page is server-rendered and full-page reloads between them.

### 1.1 Entry points
| Page | URL tail | Notes |
|---|---|---|
| Login | `/` | User ID / roll number + password (eye toggle), Sign in. Three secondary buttons (all go to one "ForgetPassword" page): Forgot/Change Password, Create New User (New Registration), Create Parent Login. A red alert says all passwords expired. |
| Home ("Notice Dashboard For Student") | `/Student/` and `/Student/index` | The landing page after login. Different layout from every other page (no sidebar). Section 2.1. |
| My Account (the dashboard) | `/Student/Dashboard` | The real dashboard. Section 3. |
| 404 page | any bad URL, e.g. the "Upcoming Interview" link | Shows the template's stock 404 plus its "App Settings" theme panel (Dark Mode, Header Fixed, Sidebar Fixed...) and template-vendor links. Took 13 s to load. |

### 1.2 Sidebar tree (exact, desktop and phone)
Profile block at the top (photo, name, ID, caret that expands a profile menu that was empty), then:

1. **Dashboard** (group, open by default): Home, My Account, My TimeTable, My Attendance, My Biometric Detail, My Library
2. **My Work Space** (group): Attendance Percentage Semester-Wise, My Delegation, Labs Assignments, Download Notes, College Wall, PSIT Club (Join Now)
3. **Online Exam** (single link, animated "NEW" badge)
4. **Events** (single link)
5. **Upload Documents** (group, "new" badge): Add Media Manager, Media Manager List
6. **Interview Questions** (group, NEW): C, Java, HR, Software Engineering (each a PDF in a new tab)
7. **MCQ for Students** (group, NEW): Python, NOSQL MongoDB, DBMS (PDFs)
8. **Miscellaneous** (group): Student FeedBack, Departmental Notice Board, My Comments, Activity Wall, Hostel Wall (dead `#` link), Share your achievement, Fine (Click) My Library, Ericsson (Facts/Q&A) (a .doc download), Footprint: Sport Event

A "double chevron" button at the bottom of the sidebar minifies it to an icon rail.

### 1.3 Top bar
Hamburger (desktop: minify sidebar; phone: slide-in drawer), brand "PSITCHE" (links to Home), a notification dropdown (inbox icon with red count badge; header "NOTIFICATIONS (n)"; the list contained a single row, "Resume", linking to the document manager), and a red **Log Out** button. A floating "Search Something..." form exists in the DOM (search icon + close) but the search trigger is commented out in the markup: no working global search.

### 1.4 Home page tabs and sub-pages
Top tabs: **PSITCHE** (notice board) and **Helpline**. Inside the notice board: Notice Board, Academic Plan, Paper Pattern, Exam Calendar, Coordinator List, Guidebook (PDF), and an Archive button.

| Page | URL | Visited |
|---|---|---|
| Notice board (list of ~18 recent notices) | `/Student/index` | yes |
| Helpline directory tab | same page, `#nav-tab-3` | yes (tab click, read only) |
| Academic Plan | `/Student/AcademicPlan/3` | yes |
| Paper Pattern | `/Student/PaperPattern/3` | yes |
| Exam Calendar | `/Student/ExamCalender/3` | yes |
| Coordinator List | `/Student/CoordinatorList/3` | yes |
| Guidebook (annual PDF) | `/assets/Guidebook/...pdf` | link only (not downloaded) |
| Notice Archive | `/Student/NoticeArchive/3` | yes |

### 1.5 Dashboard-reachable modules (My Account tiles, "Requests", "College" lists)
| Group | Page | URL tail | Visited |
|---|---|---|---|
| Attendance | My Attendance (detail) | `MyAttendanceDetail` | yes |
| | Attendance % Semester-wise | `MyAttPerSemesterWise` | yes |
| | My Delegation (on-duty/medical per period) | `StudentDelegationList` | yes |
| | My Biometric Detail | `BiometricAttList` | yes |
| | Other Activity Attendance (OAA) dashboard | `OAADashboard` | yes |
| | OAA sub-pages: Advance Intimation for O.A.A., Advance Intimation for Internship, Requests of O.A.A. | `PLAIRequest`, `PLAIRequestInternship`, `ODRequest` | opened; each redirected back to the dashboard (gated) |
| | Student Medical Request (tile "1") | `MedRequest` | opened from the tile; redirects to dashboard |
| | Student Attendance Request (tile "1") | `StudentAttRequest` | opened from the tile; redirects to dashboard |
| Timetable | My TimeTable | `MyTimeTable` | yes |
| Academics | Lab Assignment List | `LabAssignmentList` | yes |
| | Download Notes | `NotesList` | yes |
| | My Marks (assignment/exam marks report) | `TestSubjectMarksReport` | yes |
| | Online Exam / Online Test Reports (tile "19") | `OnlineTraining` | yes |
| | Online test detail (question review) | `OnlineTrainingDetails/<token>` | yes (plain link) |
| | Session Feedback | `StudentLectureReview` | yes |
| | Student FeedBack (general) | `Feedback` | yes |
| Fees | Fee Module (modal with 8 links) | `#Fee_Module_myModal` | yes |
| | Academics Fee | `AcademicsFee/1` | yes (not submitted) |
| | Annual Bus Fee (day scholars) | `AcademicsFee/3` | yes |
| | Exam Bus Fee (hostellers) | `AcademicsFee/7` | yes |
| | Enrollment/Examination Fee | `AcademicsFee/8` | yes |
| | Others Due | `AcademicsFee/5` | yes |
| | Hostel Fee (agreement + accept) | `HostelAgreement` | yes |
| | Fee Statement | `StudFeeStatement` | yes |
| | Fee Dues All Head | `HeadwiseFeeBalanceDetails` | yes |
| | Payment Receipt List | `PaymentReceiptList` | yes |
| | Single receipt | `PaymentReceipt/<txn id>` | yes (plain link) |
| | "Kdma World" tile | `onclick="alert('')"` | dead tile, nothing opens |
| Requests | Grievance Redressal Cell | `GrievanceStudList` | yes |
| | New Certificate Request | `IssueCertificates` | yes |
| | Certificate Request List | `CertificateReqList` | yes |
| | My Comment/Advice/Recommendation (mentor) | `MentorCommentList` | yes |
| | My Mentor | external profile on the parent institute's site | link only |
| | Day Scholar Gate Pass | `StudentGatePassDaysch` | yes |
| | Share Your Achievement | `AchievementRequest` | yes |
| | Vehicle registration (fixed orange button + modal) | form post to `fourwheelernumberproc` | modal only, not saved |
| Student life | PSIT Club (Join Now) | `ClubJoinList` | yes |
| | Clubs @ Institute (separate microsite) | `/Clubspsit/` | yes |
| | Institute Sports / Footprint: Sport Event | `SportsJoinList` | yes |
| | Events / Event List | `EventList` | yes |
| | College Wall | `DiscussionAll` | yes |
| | Activity Wall (Sammvad) | `SammvadList` | redirects to dashboard |
| | Departmental Notice Board / Vision & Mission | `DepartmentalNoticeBoard` | yes (empty) |
| | My Comments (staff remarks about the student) | `StudentCommentsList` | yes |
| Career | Upload Documents / Media Manager (form + list) | `MediaManager`, `MediaManagerList` | yes |
| | CV Format (resume builder) | `/CR/Resume` | yes (not submitted) |
| | Job Inbox | `/CR/Student_job_inbox` | yes |
| | Infosys Interview / assigned interview list | `StudentAssignInterviewList` | yes |
| | Upcoming Interview | `UpcomingInterview` | 404 |
| | Placement | external site | link only |
| Library | My Library (issued books + fine tables) | `StudentBooksList` | yes |
| | Central Library (e-resources link hub) | `Library` | yes |
| Content | Interview Questions (7 PDFs), Ericsson Q&A doc | `/assets/InfyNotes/...` | links only |
| College (links to the public website) | About College, Vision & Mission, Placements, Video Tutorials (YouTube), Study Material, Activities, Life @ PSIT, social links | external | links only |

Footers: social badges (Facebook, Twitter, YouTube, LinkedIn), "(c) ... Built by Institute with a heart", two floating action buttons (SIH problem statement link, vehicle registration), scroll-to-top button.

Iframes/embedded apps: the College Wall page embeds a rich-text editor (CKEditor) inside an iframe that points back at the same page; the Resume builder has four such editor iframes; the Clubs microsite embeds two Facebook like-box iframes. Everything else is plain server-rendered HTML. There is an Android app (a "Get it on Google Play" badge on Home).

### 1.6 Pages not reachable or behaving oddly
- `MedRequest`, `StudentAttRequest`, `SammvadList`, `PLAIRequest`, `PLAIRequestInternship`, `ODRequest` all bounce back to the dashboard, even when opened from the real tile (confirmed by clicking). The student has pending counts on those tiles, so this looks like a server-side gate (window closed or missing parameter), not a missing page. The UI gives no explanation.
- `UpcomingInterview` and `Hostel Wall` are dead (404 and `#`).
- Slow pages seen: OAA dashboard 28.8 s, Headwise Fee Balance 9.5 s, 404 page 13 s, Job Inbox 4.3 s.

---

## 2. Page by page

Common to almost every inner page (called "the shell" below): breadcrumb ("Home / page"), a huge bold page title (40 px, weight 900), an orange pill **Back** button at the top right, a full-width dismissible teal alert reading "TimeTable Date is Successfully Changed" (a stale banner that appears on every page, a bug), then one or more **panels** (green gradient header with the title and four round buttons: expand, reload, collapse, close; dashed green border). Lists are DataTables with: "entries per page" (10/25/50/100/All), Copy / CSV / Excel / PDF / Print buttons, a Search box, sortable column headers, first/prev/1/next/last pager, and a "Showing x to y of z entries" line. Empty tables say "No data available in table".

### 2.1 Home (notice dashboard) `index`
Layout, desktop: left 2/3 = a macOS-style window panel ("Notice Board", three coloured dots) containing tabs; right 1/3 = a profile hero (cover gradient, photo, name, ID, Google Play badge) above an "Important Links" strip of six square tiles (My Account, TimeTable, My Attendance, Placement, My Library, Logout) and an "Activity Wall" label; under the notice window, a dark translucent welcome card with Vision and Mission text over a stock photo background.
- **Notice Board tab**: sub-tabs (Notice Board, Academic Plan, Paper Pattern, Exam Calendar, Coordinator List, Guidebook) and an **Archive** button (fixed top right). A "Search Notices..." box filters the list client-side as you type. The list is ~18 rows: numbered blue circle, title, date and time ("02/12/26 14:04 pm" style), an optional green **Yesterday** badge on fresh items; the whole row is a link that opens a PDF in the same tab (no preview, no categories, no tags, no read state). The window scrolls inside itself.
- **Helpline tab**: title "Important Phone No. & Helpline", then 11 groups each with a table (Sr. No, Name, Designation/Department, Mobile No., Ext. No., Email): Administration, Technical Support & Services, Department of Placements, Maintenance, Hostel (wardens by hostel), Front Office, Medical (incl. ambulance), Security, Store, Transport / Bus, Library. A real directory of who to call.
- Phone: the sidebar is absent here; profile hero stacks on top, tiles are a 2-column grid (6 tiles), then the "Activity Wall" label (which has no content visible). Screens: `p-home.png`, `home-helpline-fold.png`, `m-home-fold.png`, `m-home-full.png`.

### 2.2 My Account (dashboard) `Dashboard`: see section 3.

### 2.3 My TimeTable `MyTimeTable`
Panel 1: a bordered "Change Date" card: date picker (calendar icon) + blue **Show** button. Panel 2: the weekly grid. Columns: Day/Lecture then 1st..9th period, each with its clock time in the header (45 to 55 minute periods, lunch gap between 4th and 5th; the 9th has no time printed). Rows Monday to Saturday. **Today's row is solid red**. Cells hold the class (empty in the exam week, no message either way). The "Show" would POST the chosen date and re-render. States: empty week shows the bare grid with no "no classes" text. Screens: `p-timetable.png`, `m-timetable-full.png`.

### 2.4 My Attendance `MyAttendanceDetail`
Summary block (centred, bold): Total Lecture; Total Absent + OAA; O.A. Attendance (a link to the OAA page); Attendance % without PF; Total PF; Total ML (medical leave); Attendance % with PF; the formula in red "How To Calculate Percentage = 100-(((Total Absent-Total OAA)/Total Lecture)*100)". Table below: Serial No., Date, P-1..P-9, only for dates with at least one non-present mark. Cell codes: `ABS` (red), `M` (medical), `O` (other-activity/on duty), blank = present or no class. DataTable with the export buttons. Screens: `p-attendance.png`, `m-attendance-fold.png`.

### 2.5 Attendance % Semester-wise `MyAttPerSemesterWise`
Table: Semester, Total Lecture, Absent, Delegation, Percentage (%), one row per semester. Export buttons.

### 2.6 My Delegation `StudentDelegationList`
One row per period excused: Sr. no., Date, Period, Type (MEDICAL or MISC). 17 rows in this account, so a single day of activity is 8 rows (verbose: no grouping by day).

### 2.7 My Biometric Detail `BiometricAttList`
"Daily Biometric Attendance": date picker (defaults to today) + Show. Table: Sr.No., Date-Time, Device Name (door/library readers, a code per device). Useful as an in-campus entry log.

### 2.8 Other Activity Attendance `OAADashboard`
Three plain buttons: Advance Intimation for O.A.A., Advance Intimation for Internship, Requests of O.A.A. The target pages bounced to the dashboard (section 1.6). Very slow page (28 s).

### 2.9 Lab Assignment List `LabAssignmentList`
Columns: S.no, Section, Subject Code, Assignment No, Assignment (description), End Date, Uploaded Date, Status, Action. The only row was a past item whose action reads **Blocked** (deadline passed).

### 2.10 Download Notes `NotesList`
Columns: S.no, Faculty, Subject Code, Description, File (download icon), Uploaded Date. 22 rows, newest first, up to two years old; several descriptions are just "." or ","; subject is only a code.

### 2.11 My Marks `TestSubjectMarksReport`
A select "Select Test": PU, CT-2, CT-1, ASG-3, ASG-2, ASG-1, and a **Show** button (it would POST). Table "Student Marks Semester Wise Report": Semester, Marks, Percentage (%). Empty until a test is chosen/published.

### 2.12 Online Exam / Online Test Reports `OnlineTraining`
Table: Serial No., Exam Date, Test Name (long machine code made of date + year + section), Marks Per Ques., Negative Marks, Marks / Out of, Percentage, Action **View**. 15 rows. Marks per question and negative marks are shown as columns (negative marking supported but zero in all rows). Screens: `p-onlinetraining.png`, `m-onlineexam-full.png`.
- **Online test detail** (View): panel "Online Training Exam Details": table with S.no, Attempt Answer, Correct Answer, Status (tick/cross icon column), and under each row the **full question text with its four options**. 80 rows for one test. No explanation text, no topic grouping, no timer, no rank. Screen: `p-onlinetraining-detail.png`.

### 2.13 Session Feedback `StudentLectureReview`
Page states the rule: "Feedback of a particular session can only be provided within a timespan of 48 hours after the attendance of the session is marked by faculty". Nothing is listed (no eligible session at the time). A hidden POST form exists.

### 2.14 Student FeedBack `Feedback`
Panel "Active Feedback": empty (no active survey). Surveys are presumably staff-launched.

### 2.15 Fee module (modal on the dashboard)
Modal titled Fee Module, a list of eight links: Academics Fee, Annual Bus Fee (For Day Scholar only), Exam Bus Fee (For Hosteler Only), Hostel Fee, Enrollment/Examination Fee, Others Due, Fee Statement, Fee Dues All Head.

### 2.16 Fee head page `AcademicsFee/<head>` (heads 1, 3, 5, 7, 8)
Panel "Fee Details". Read-only header table: Fee Session (a select, current session), Student Name, ID / roll number, Branch / Section, Fee Type, Previous Due Amount, Total Fee Amount / Total Deposited, Current Session Fee, Current Session Deposited, Minimum Deposit Fee, Balance Fee. Below it a payment form: radio **Full Due / Minimum Due / Others**, an Amount number field (pre-filled by mode; free only for Others), Comments textarea, and a **Pay Now** button (would start an online payment through the bank gateway; not clicked). Each fee head is its own URL with its own balance.

### 2.17 Fee Statement `StudFeeStatement`
A small identity table (section, roll, name, father's name, mobile, print timestamp), then a ledger: Sr.no, Date, Transaction Id, Fee Head, Mode of Payment (Online/Offline), Remark, Debit, Credit. Imposed fees appear as Debit rows ("Academic Fee Impose for Session ..."), payments as Credit rows. Footnote: "computer generated statement, not for legal purposes". Printable.

### 2.18 Fee Dues All Head `HeadwiseFeeBalanceDetails`
One-row table: Academic, Hostel AC, Bus, Others (balance per head). Very slow (9.5 s).

### 2.19 Payment Receipt List and receipt `PaymentReceiptList`, `PaymentReceipt/<id>`
Table: S.no, Transaction Status (**Success** / **Failure**, failed attempts are listed too), Transaction Id, SBI RefNo, Amount, Created, Details (**Open**, opens the receipt in a new tab). The receipt page is a printable "Payment Transaction Details" card: institute name and address, toll-free number, SBI reference number, narration, transaction number and time, status, category, student and father name, branch/section, fee head and amount, amount in figures and in words, and legal footers ("admitted provisionally", "non-refundable", "computer generated receipt, no signature").

### 2.20 Hostel Agreement `HostelAgreement`
A long "Hostel Undertaking, Key Rules & Regulations" numbered text (includes a reward rule: 90 percent attendance earns an automatic gate pass and a cash reward band), a table, a declaration, a checkbox and an **ACCEPT** button (an e-signature by checkbox; not touched).

### 2.21 Grievance Redressal Cell `GrievanceStudList`
Table: S.no, G.R.Id, Message, Submission date, Response Message. Empty. (A form to raise one is presumably elsewhere on the page, not exposed.)

### 2.22 Certificate Request `IssueCertificates` and list `CertificateReqList`
Form: Type of Certificate (select: Bonafide, Character, PDC (Provisional Degree Certificate), NOC, Other), Enrollment Number, Program-Branch-Year, Purpose, "Final Year Marksheet Submitted (passed out students)" yes/no radios, Special Mention, **Submit Request**. An "Important Guidelines" list below (e.g. transfer certificates are not issued, what to write for passport/GATE bonafides, authorisation letter for passed-out students). The list page has columns S.no, Program-Branch-Year, Type of Certificate, Purpose, Final Year Marksheet Submitted, Special Mention (no status or download column: you cannot see approval state or download from here).

### 2.23 Mentor's Comment / Advice `MentorCommentList` and My Comments `StudentCommentsList`
Both read-only tables of remarks written by staff: (S.no, Type, Comment, Submission Date) and (Roll No., Name, Section, Comment, Reported_By). Empty here.

### 2.24 Day Scholar Gate Pass `StudentGatePassDaysch`
Top card shows name, roll, section, **current attendance percentage**, Type (Day Scholar), Previous number of gate passes. Form: Comments textarea + Submit. History table: S.No, Date, Comment, Approve By, Gate-Out (when the guard scanned it). A gate-pass request is therefore tied to attendance.

### 2.25 Share Your Achievement `AchievementRequest`
Form: Category (select of eight: Research publication/book/patent, Professional certificate, Sports, Cultural, Internship, Coding competition, Startup pitch, Other (then a "specify" text)), Upload proof (a select of the student's own uploaded documents; note says only PDFs uploaded through the Media Manager can be used), Details textarea, Submit. History table: Sr., Category, Detail (if other), Detail, Proof (link).

### 2.26 Upload Documents `MediaManager`, `MediaManagerList`
Form "Media Manager": Title, Category (16: 10th/12th certificate and marksheet, current course 1st/2nd/3rd year marksheet, Diploma, Resume, Graduation final year marksheet, GATE hall ticket, Student offer letter, OA Attendance, Medical Request, Achievements, Student Attendance Request), file chooser, Upload and Cancel. Instruction: max 5 MB; JPG, GIF, PNG, PDF, DOC, DOCX only. This is also where **attachments for medical and attendance requests are uploaded first**, then picked in the request. List page: category filter pills ("Show All" plus each category), each document as a titled item with an uploaded date.

### 2.27 CV Format (Resume) `/CR/Resume`
A long builder: Objective; Academic qualifications (Xth, XIIth/Diploma, Graduation: year select, exam, board, CGPA/%); expandable [+] sections for Technical domain expertise, Projects (title, duration, team size, technology, role), Industrial training, Responsibility, Achievements; Personal details (father, mother, DOB, languages, address, email, mobile); Declaration checkbox; Submit. Rich-text boxes are CKEditor iframes.

### 2.28 Job Inbox `/CR/Student_job_inbox`
Header "Department of Placements", then "Companies Not Eligible" (empty list). Separately, Assigned interviews list (Sr.no, Interview Date, Action), empty. Placement module is a different sub-app (`/CR/`).

### 2.29 Clubs and sports
- **PSIT Club (Join Now)** `ClubJoinList`: select of 14 clubs (English, Coding, Energy, Finance, IKS, Photography, Technical, Marketing, Cultural, Social Service, Eco, HR, Value Education, Yoga/Wellness), a Submit button, and a history table (S.No, Club Name, Apply Date).
- **Sports** `SportsJoinList`: select of 8 sports (athletics, badminton, basketball, carrom, chess, football, table tennis, volleyball) + "Join Now", and a history table (S.No, Sports Name, Join Date).
- **Clubs @ Institute** `/Clubspsit/`: a separate light marketing microsite: "Our Clubs" grid, club write-ups, gallery, contact, Facebook widgets, popular events/reviews blocks (looks dated, different template from the app).
- **Events** `EventList`: table S.No, Event, Event Manager, Start Date, Last Date, View Detail (empty).

### 2.30 College Wall `DiscussionAll`
A post composer: "Write on College Wall", "Display on wall" From and To date pickers, a rich-text editor (Source, Styles, Format, Font, Size...), Submit. No visible feed on this page. Posts have a display window (start and end date).

### 2.31 Library
- **My Library** `StudentBooksList`: panel "My Library Account Information" (issued books: Sr.no, Accession_No, Title_Name, AuthorName, Issue_Date, Return_Date, Type) and "Library Fine Detail" (Sr.no, Accession_No, Title_Name, Issue_Date, Return_Date, Receive Date, Remark, Fine, T.AMT). Both empty in this account.
- **Central Library** `Library`: a hub of 16 external links to e-resource sites (national digital library, NPTEL/SWAYAM, open textbooks, MOOCs, UPSC past papers...).

### 2.32 Academic Plan / Paper Pattern / Exam Calendar / Coordinators / Archive
- **Academic Plan**: title "Institute Academic Calendar for A.Y. ..." (the heading still shows an older academic year than the dates below it). A two-column list of events with date ranges: class commencement per year, Assignment I/II/III windows, CT-I and CT-II windows, Pre-University exam window. Then headed blocks: **Syllabus Coverage** (rule: how many units must be done before each test), Paper Pattern, List of Holidays, List of Event, Important Note (the last four were empty).
- **Paper Pattern**: rules for faculty submitting papers plus a one-row table (examination, pattern). Written for faculty but shown to students.
- **Exam Calendar**: table Examination, CT I, CT II, PU. Empty in this account.
- **Coordinator List**: table S.no, Section Name, Employee Name, Employee Code, Department Name, Mobile No. 51 rows: **one coordinator per section** with a phone number (a section-to-teacher contact map). Panel title wrongly says "Total Lecture".
- **Notice Archive**: table S.no, Title of Notice, File (View). 100 rows per page on screen, 5,700 px tall; archive goes back to 2017.

### 2.33 Login page and password pages
Full-bleed campus photo, card with logo mark, institute name, two inputs with floating labels, eye toggle on the password, full-width green Sign in, three blue gradient link buttons with arrow icons, and a pink dismissible alert. A page-load spinner shows at the top right and a thin green progress bar crawls across the top while loading (Pace.js). Screen: `login-desktop.png`.

---

## 3. The student dashboard (My Account) in detail

Screens: `dashboard-full.png`, `dash-desktop-fold.png`, `dash-desktop-scroll0.png` .. `dash-desktop-scroll3.png` (viewport shots at four scroll positions, free of the fixed-header distortion in the full-page capture), `m-dashboard-fold.png`, `m-dashboard-full.png`. Page height 2,300 px desktop and 5,000 px phone; load 2.1 to 3.5 s.

Order, top to bottom (desktop, content column right of the 250 px sidebar):
1. **Quick-link strip** (horizontal carousel with an arrow): Upcoming Interview, CV Format, Activity Wall, Vision & Mission, Fine (Click)/My Library, Day Scholar Gate Pass, My Comments, Event List. Cards are tinted (orange, green, blue) with an icon and a coloured top border. Two of them are dead (404 or redirect).
2. **Three stat cards** (white, shadow, big icon left, label right): (a) **Attendance**: one line "TL | P | PF | Ab" (total lectures, present, PF, absent) and a second line "With PF: x % | Without PF: x %", titled My Attendance, links to detail; (b) **My Documents** with a count; (c) **Job Inbox**. Note: the attendance card is a text line, not a gauge or chart.
3. **Vision/Mission carousel** (quote card with a mark icon and a student avatar, previous/next arrows).
4. **Profile card**: grid of icon + label + value: University Roll No., Library Code, Email, Section, Mobile No., Birth Date, Local Address, Permanent Address. Shown in plain text on the dashboard (privacy weakness).
5. **Left column, four "ribbon" shortcut cards** (coloured, folded corner): Payment Receipt List, Fee Module, Kdma World (dead), Student FeedBack, each with an animated NEW gif.
6. **Right column, "Today's Class" panel**: header with a "NEW" gif and three small buttons (Download Notes, My Library, Upload Documents); the same 9-period grid as the timetable (empty row when there is no class); then a row of three feature cards (Infosys Interview, Ericsson Facts/Q&A, Footprint: Sport Event) each with a small green progress-like underline; then four icon shortcuts: Lab Assignment, My Marks, Share Your Achievement, Session Feedback.
7. **Four count tiles** with a gradient border (tap targets, open in a new tab): Other Activity Attendance (count), Student Medical Request (count), Student Attendance Request (count), Online Test Reports (count). The numbers are counts of the student's own items, with an icon.
8. **Three directory columns** under a white card: REQUESTS (Grievance Redressal Cell, New Certificate Request, Certificate Request List, My Comment/Advice/Recommendation, My Mentor, Institute Sports, My Biometric Detail), INTERVIEW QUESTIONS (7 PDFs, each icon + title + one-line description), COLLEGE (Clubs, About College, Vision & Mission, Placements, Video Tutorials, Study Material, Activities, Life @ PSIT). This block repeats the sidebar.
9. **Social badges** and copyright footer.
10. **Floating items**: orange "Registration of Four Wheelers for Entry in the Campus" button (opens a modal with a single field and Save) and a blue "SIH-2026 Problem Statement" link button, both fixed bottom-right and covering content; a round scroll-to-top button.

**Above the fold on desktop (1440x900):** the sidebar, the quick-link strip, the three stat cards and the top of the profile card. Today's Class is not visible without scrolling; fee info is only a shortcut tile (no balance shown anywhere on the dashboard).
**Above the fold on phone (390x844):** top bar (hamburger, brand, inbox badge, Log Out on a second row), the first quick-link card (carousel), attendance card, My Documents card, Job Inbox card, and the start of the vision carousel. Today's Class and fees are several screens down. The two floating banners cover roughly the bottom fifth of the phone screen at all times.

Charts: none on the student dashboard. A charts library (amCharts 5) is loaded on every page and a "chart section attendance data" placeholder is commented out in the sidebar, so a chart was planned and not shipped. Attendance is shown as text only.

Not on the dashboard at all (despite a student wanting them there): fee balance due, next class countdown, upcoming test dates, a unified "what happened today" feed, notice highlights (notices live on Home).

---

## 4. Visual design language

Template: Bootstrap 5 "Color Admin" (Material variant) with a custom green theme (vendor stylesheet `material/app.min.css` plus three custom sheets). Libraries detected in the page: jQuery, DataTables (+ Buttons, Responsive, FixedHeader, ColReorder, KeyTable, Select, RowReorder), pdfmake + JSZip (client-side PDF/Excel export), Pace.js (top progress bar and loader), SweetAlert2 (dialogs), Gritter (toasts), Select2, daterangepicker, bootstrap-datepicker, timepicker, CKEditor 4 (rich text), Swiper, Lity and Lightbox2, PerfectScrollbar, amCharts 5 (loaded, unused), Google Charts loader, Iconify, moment.js, js-cookie. About 100 script/style requests per page: the reason pages take 1 to 3 s.

Layout shell: fixed 60 px top bar (same pale green as the page, 1 px soft shadow), fixed 250 px left sidebar (white, with a profile cover photo block, group menu with a caret), content column with 30 px side padding. Sidebar minifies to an icon rail; on phone it is an overlay drawer opened by the hamburger.

Palette (computed styles):
| Role | Value |
|---|---|
| Page and top-bar background | `#f1f7ee` (pale green) |
| Body text | `#333333`; table header text `#263238` |
| Sidebar background | `#ffffff`; sidebar submenu `#e4f6ff` (pale blue) |
| Active sidebar group, panel header base | `#476c37` (olive green); panel headers add a green gradient with a lighter yellow-green glow |
| Primary (Bootstrap var) | `#2196f3` blue |
| Success | `#009688` teal; Info `#00bcd4` cyan (used for the "window" title bars and section label chips) |
| Warning | `#ff9800` orange (Back button uses a lighter orange pill) |
| Danger | `#f44336` red (Log Out, ABS, today's timetable row, vehicle button is orange-red) |
| Border | `#cfd8dc` blue-grey |
| Panel shadow | inset greenish glow `#e2edda` at the bottom |
Login and Home use a full photo background with a dark overlay; the Home profile hero uses a multi-colour blue/violet/green cover gradient.

Typography: Roboto, 13 px base, line height 19.5 px, weights 400 to 900; page titles 40 px / 900 (very heavy and oversized next to 13 px body); labels uppercase for section headings on the dashboard (REQUESTS, COLLEGE).

Iconography: mix of Google Material Icons (sidebar, tiles), Font Awesome (panel buttons) and a coloured flat illustration set (dashboard tiles); animated "NEW" GIF badges (a visual noise source); emoji (vehicle modal).

Cards: white, 3 px radius, soft shadow; stat cards have large icons; some tiles use a gradient border; "ribbon" cards have a folded corner; panels have a dashed green border and window-style round buttons. Radius is inconsistent (3 px panels, pill buttons, rounded tiles).

Tables: DataTables default (bordered, sortable arrows, 8 px padding, striped light grey rows), export buttons in slate blue, pagination in blue, search box top right. On phone the table keeps all columns and scrolls horizontally inside its panel; row wrapping makes some dates break across lines.

Badges: small coloured pills ("Yesterday", count badge on the inbox, "new").

Animations observed: a thin green progress bar and spinner while a page loads, sidebar group slide, carousel slides, a pulsing/animated NEW gif, hover lift on tiles. No skeleton loaders; the page is blank or shows the old page until the new one arrives.

Dark mode: the template includes it (the 404 page exposes the "App Settings" panel with a Dark Mode toggle, header/sidebar fixed options), but the panel is empty on normal pages, so students cannot use it.

Responsive behaviour (390 px): no horizontal page overflow on all 11 phone pages checked (scroll width equals client width). Sidebar becomes a drawer with an overlay; top bar wraps (Log Out moves to a second row); stat cards stack; the viewport meta disables pinch zoom (`user-scalable=no`, an accessibility problem); the page title and the orange Back button overlap on phone (see `m-attendance-fold.png`); floating banners cover content. Home has no sidebar on phone. Screens: all `m-*.png`.

---

## 5. Interaction patterns

Navigation speed (cold, headless, no cache, to network idle): login 1.5 s; Home 1.0 to 1.8 s; Dashboard 2.1 to 3.5 s; most list pages 0.8 to 1.2 s; fee head pages 0.8 to 2.9 s; Fee Statement 2.0 s; Clubs microsite 3.3 s; Job Inbox 4.3 s; Headwise Fee Balance 9.5 s; OAA dashboard 28.8 s. Every navigation is a full reload that re-downloads ~100 assets. On the phone the same pages took 0.8 to 3.5 s.

Modals and drawers: Bootstrap modals for Fee Module and Vehicle Registration; a slide-in sidebar drawer on phone; a notification dropdown; SweetAlert2 dialogs (loaded; the dead "Kdma World" tile fires a bare browser alert with empty text).
Toasts/alerts: dismissible coloured alert bars (the stale teal "TimeTable Date is Successfully Changed" bar appears on every page; the pink password-expiry bar on login); Gritter toasts are loaded.
Loading: Pace top bar plus spinner; no skeletons; nothing disables buttons.
Search: Home notice list has an instant client-side filter; every DataTable has its own search box; there is no global search (commented out).
Notifications: the bell shows a count and a dropdown that held a single "Resume" item (it is a documents counter, not a notification feed). No push, no unread marks on notices, no per-user notice targeting visible.
Profile menu: clicking the profile block expands an empty area (no settings, no change-password link inside the app; password change lives on the login page).
Page controls: every panel has expand (fullscreen), reload, collapse and close buttons (close only hides the panel until reload).
Exports: Copy, CSV, Excel, PDF, Print on every list (client-side, uses pdfmake/JSZip).
Gating: several request pages silently redirect to the dashboard with no message.
Forms: plain posts with server redirect; confirmations as an alert bar or an inline message; the Session Feedback page states its own 48-hour rule in words.

---

## 6. Inferred views for other roles (NOT observed; inferred from labels and hints)

Evidence for other logins: the login page offers "Create New User (New Registration)" and "Create Parent Login"; student pages show data entered by others ("Faculty" on notes, "Approve By" on gate passes, "Reported_By" on comments, "Response Message" on grievances); sessions are "marked by faculty"; the Paper Pattern page is addressed to faculty and HoDs; the Helpline lists admin, placement, hostel, medical, transport, security and library offices; a coordinator is assigned per section; the dashboard routes `/CR/` (placement) and `/Student/` suggest sibling areas for staff.

Inferred, and not verified (no other role was logged into):
- **Teacher/faculty**: mark period-wise attendance (codes P/ABS/O/M and delegations) which locks session feedback for 48 hours; upload notes and lab assignments with end dates and view submissions; create online MCQ tests by section (the test names carry section and assignment codes); enter marks for CT, PU and assignments; submit question papers (to the HoD); write comments/advice on students (these are the rows students see as "My Comments" and mentor comments); approve gate passes; act as section coordinator; see their own timetable and substitutions.
- **HoD / department head**: collect and approve CT papers; departmental notice board and vision/mission page (a "Departmental Notice Board" page exists on the student side and is empty); mentor allocation; approve student requests (medical, OAA, attendance correction, achievements) and delegation; coordinator assignment per section.
- **Staff/admin/office**: publish notices (PDF upload) and the Academic Plan, Exam Calendar, Paper Pattern; impose fees ("Academic Fee Impose" ledger rows with an offline mode); approve certificate requests and grievances (response message); manage hostel and gate (gate-out scan, hostel agreement text); manage transport/bus fee heads and routes; library issue/return with fine; placement cell sends job inbox entries, assigns interviews, controls company eligibility ("Companies Not Eligible"); manage clubs/sports/events; accounts reconciliation (a "Tally Id" on receipts suggests accounting-software export; a bank gateway reference is stored per transaction).
- **Parent**: "Create Parent Login" implies a read-only parent role bound to a student (the earlier study also found this). Not seen.

---

## 7. Feature gap table (ERP feature versus Gaurav Classes)

Gaurav Classes status is from `README.md`, `docs/ERP-STUDY.md` and `docs/PHASE-*.md` (phases 0 to 11 and A to J; several recent phases are local only, not deployed). "Adapt" says what a coaching centre should actually do. Fine-grained ERP details that Gaurav already covers are collapsed.

| ERP feature | In Gaurav Classes? | Recommended adaptation for a coaching centre |
|---|---|---|
| Notice board with search, "Yesterday/New" badge and archive | Partly: announcements by scope, categories, pin, expiry, read counts, inbox, WhatsApp lists (phases 8, E, J). No archive page, no client search on the student home | Add search and "New" badge on the family notice list; add an "Earlier notices" archive view |
| Notices as PDFs only | Better already (structured) | Allow an optional PDF attachment on a notice |
| Helpline / who-to-call directory (11 groups) | No | Small "Contact us" screen per branch: front desk, accounts, coordinator, transport if any; one tap to call/WhatsApp |
| Coordinator per section with phone | No (teachers per batch, no contact screen) | Show "Your batch coordinator" with a call/WhatsApp button on the student home and batch page |
| Academic calendar (assignments, tests, exam windows, holidays) | Partly: closures calendar (phase C), syllabus plan (J) | A single "Calendar" screen for a batch: tests, holidays, syllabus checkpoints, with .ics export later |
| Syllabus coverage rule (units before each test) | Yes (phase J syllabus plan) | Keep; show on the batch page as a progress strip |
| Paper pattern notice | No | Optional: a pinned "Exam pattern" note per test series |
| Period-by-clock-time weekly grid with today highlighted | Partly: today's classes and weekly template with exceptions | Add a week grid view for admins/teachers; highlight today; show "No classes today" text |
| "Change date" jump on timetable | No | Add a date picker or week arrows |
| Attendance with codes, formula printed, per-semester percentage | Yes (phase D codes, monthly %, 75 percent flag) | Print the formula on the student screen and "classes you can still miss" |
| Delegation (on-duty/medical per period) list | Partly: leave/medical codes and requests (phase H) | Keep the request; group by day |
| Biometric / door entry log | No | Skip, or a "check-in log" only if the centre uses a scanner/QR |
| Other-activity attendance and advance intimation | No | Skip for coaching, except "approved leave" which exists |
| Attendance correction and medical request with attachment | Yes (phase H leave/correction) | Add an optional attachment (photo of a medical note) |
| Lab assignments with auto "Blocked" after the deadline | No assignments module (DPP is content) | Add "Homework/DPP with due date" with auto-lock and reminders |
| Notes download list (faculty, subject, date) | Yes (content library, notes with moderation) | Add subject names and chapter grouping, hide junk descriptions |
| Online test list, per-question review, negative marks | Yes and better (ranks, topic analysis, explanations) | Keep the "Attempted vs Correct" review table pattern for the answer review |
| Marks report by exam type (CT/PU/ASG) and by semester | Partly: test results, ranks | Add a "Progress" screen: marks per test type over time, with a trend chart |
| Session (lecture) feedback within 48 hours | Yes (phase J) | Keep the 48-hour rule |
| General feedback/survey (active surveys) | No | Optional: a monthly batch survey that a branch admin launches |
| Fee head pages with Pay Now modes (Full, Minimum, Others) | Record-only, instalments, UPI QR, dues (phase 3) | Show Full due / Next instalment / Other amount choices on the family fee screen, then the UPI QR |
| Fee ledger (debit/credit) statement | Partly: payments and receipts; no ledger view | Add a "Statement" tab: fee imposed, discount, payment, balance running total |
| Head-wise balance (academic, hostel, bus, other) | One plan per enrolment | Only if centres add extras (test series, books, transport); else skip |
| Payment attempts list incl. failed ones | No gateway | Not needed (record-only). If a gateway is added, log failed attempts |
| Receipt page (print/PDF) | Yes (printable receipts, WhatsApp share) | Keep; add amount in words |
| Hostel agreement and e-accept | No | Skip (not relevant), but reuse the "I accept" pattern for a fee/refund policy at admission |
| Bus fee, exam bus, bus routes | No | Optional only for centres that run buses; otherwise skip |
| Grievance cell with response message | Yes (complaint kind, phase H) | Keep; show the response on the home screen |
| Certificate request (Bonafide, Character, PDC, NOC) | Yes (bonafide, attendance, fee-paid, phase H) | Add status and a download link on the list (the ERP list has neither) |
| Mentor comment and "My comments" from staff | No | A private "Teacher remarks" timeline per student (visible to parent) |
| Day-scholar gate pass tied to attendance | No | Skip; maybe an "early leave note" for a minor student |
| Share achievement with proof | No | Add a "Wins" wall: toppers, medals, with proof and admin approval |
| Documents locker (16 categories, 5 MB) | No | Admission documents (ID, marksheet, photo) with verified/pending status |
| Resume builder, job inbox, interviews, placement | No | Skip (college only) |
| Interview Q&A and MCQ PDF libraries | Content library covers it | Skip |
| Clubs, sports, events, college wall | No | Mostly skip; keep "Events" (demo day, parent meet) as announcements with an RSVP |
| Library (issued books, fines, e-resources) | No | Skip, or a simple "Book lending shelf" later |
| Phone app (Android listing) | PWA with push (phases 7, F) | Keep PWA; consider a Play Store wrapper later |
| Global search | No | Add a command search (student, batch, receipt) for staff; for students, a search over notes and videos |
| Notification bell as a feed | Yes (phase E inbox, push) | Keep; the ERP bell is only a counter |
| Dark mode | No | Optional; the ERP hides it |
| Excel/PDF/Print export on every table | CSV on reports | Add CSV and Print to staff lists (not on student screens) |
| Vehicle registration, SIH banner, social badges | n/a | Skip; avoid floating banners |

---

## 8. Prioritised UI/UX ideas for the Gaurav Classes redesign

Screenshot references are inside `.private/erp-study2/`.

### Must (do first)
1. **One screen, one job dashboard for students and parents ("Today").** The ERP puts attendance as text on a stat card and buries today's class and fees below the fold. Do the opposite: first screen = next class (with countdown and changed-class badges), attendance percentage as a ring with "you can miss N more", fee balance and next instalment, newest notice. Refs: `dash-desktop-fold.png`, `m-dashboard-fold.png` (what not to do), `dash-desktop-scroll1.png`.
2. **Printed formulas and plain empty states.** The ERP prints the attendance formula (good) and shows nothing for an empty week (bad). Show the formula under the percentage and say "No classes today" with a reason. Refs: `p-attendance.png`, `p-timetable.png`.
3. **Today's row highlighted on the week grid with the period times in the header, and a date picker.** Refs: `p-timetable.png`.
4. **Notices with search, a "New" pill, categories and an archive**, instead of numbered PDF rows. Refs: `p-home.png`, `p-archive.png`.
5. **Fee screen with ledger and choices**: balance cards on top, a ledger (imposed, paid, balance), "Pay full / next instalment / other amount" choices ending at the UPI QR; receipts list with an "Open" button. Refs: `p-fee-statement.png`, `p-fee-acad.png`, `p-fee-receipts.png`, `p-receipt-detail.png`.
6. **Request status everywhere.** The ERP's certificate list has no status and its request pages silently redirect. Show Pending/Approved/Rejected with a note and a download link; explain closed windows. Refs: `p-certlist.png`, `p-certnew.png`, `p-attrequest.png`.
7. **Phone first**: bottom tab bar, no fixed floating banners, no zoom lock, page title and action button never overlap. Refs: `m-attendance-fold.png` (overlap and dense table), `m-sidebar-open.png` (the drawer to replace by a tab bar).

### Should
8. **Teacher dashboard (inferred from the faculty tasks)**: "My classes today" with a one-tap attendance button, pending approvals (leave, notes to share, requests), upcoming tests and results to publish, doubts/feedback waiting.
9. **Branch-admin dashboard**: today's collections, dues over N days, classes cancelled/substituted, attendance below 75 percent, new admission requests, with each number linking to a pre-filtered list. The ERP has no such staff-facing numbers in the student view, so build from `docs/PHASE-I.md` summary tables.
10. **Owner dashboard**: a branch comparison strip (collections, attendance, enrolments) and a "needs attention" list. Not in the ERP at all.
11. **Test review table** (attempted vs correct, tick/cross column, question text under each row) as the base for answer review, with explanations added. Refs: `p-onlinetraining-detail.png`, `p-onlinetraining.png`.
12. **Progress screen**: marks per test type over time with a trend line and batch average (the ERP has a Marks page with only a select and an empty table). Refs: `p-marks.png`.
13. **Contacts**: "Who to call" card (coordinator, front desk, accounts) on the student home. Refs: `home-helpline-fold.png`, `p-coordinators.png`.
14. **Documents locker with categories and verified status** for admissions. Refs: `p-mediamgr.png`, `p-mediamgrlist.png`.
15. **Homework/DPP with deadline and auto-lock** and a status pill, plus a pre-deadline reminder. Refs: `p-labassign.png`.
16. **Notification bell as a real feed** with unread marks, not a counter. Refs: `dash-notifications-dropdown.png`.

### Could
17. Keep the ERP's **quick-links strip** idea but limit it to four tiles and personalise it by role.
18. **Gate/entry log or QR check-in** only if a centre wants it. Ref: `p-biometric.png`.
19. **Achievements wall** with admin approval. Ref: `p-achievement.png`.
20. **Dark mode** (the template has it hidden): worth shipping for evening study. Ref: the 404 page's settings panel (`p-upcominginterview.png`).
21. **Export buttons** (CSV/Print) on staff lists only; the ERP shows them to students too, which adds clutter. Ref: `p-notes.png`.

### Things to avoid (seen in this ERP)
- A stale success banner on every page; dead tiles (alert with empty text); a "Hostel Wall" link to nothing; a global search that is commented out.
- Personal address, phone and date of birth printed on the dashboard.
- Three duplicate menus (sidebar, tiles, directory lists) for the same pages.
- Animated "NEW" GIFs, 40 px black page titles beside 13 px body text, floating banners.
- Pages that take 10 to 29 seconds with no spinner explanation; ~100 assets per page.
- Test names as machine codes; subjects shown only as codes; notes described as ".".
- Large per-page data downloads (a 100-row archive and full DataTables in the browser).

---

## 9. What the first study missed (top items found this round)

1. Helpline directory tab on Home (11 office groups with call/extension/email).
2. Notice list search, the "Yesterday" badge, and the archive with 100 rows back to 2017.
3. Annual Guidebook PDF link and the section-to-coordinator list (51 rows with phone).
4. Other Activity Attendance (OAA) module: dashboard, advance intimation for activities and internships, request list; plus the Delegation list (per period, type MEDICAL or MISC).
5. Attendance code set (ABS, M, O) and the semester-wise attendance page that includes a Delegation column.
6. Biometric/door and library reader log with a date picker.
7. Fee payment forms: session select, Full Due/Minimum Due/Others radio, comments, Pay Now; one URL per fee head including Exam Bus and Enrollment/Examination.
8. Payment attempts list that includes failed attempts with bank reference numbers, and a printable per-transaction receipt with amount in words.
9. Fee ledger with imposed fees as debit rows and a head-wise balance page (which loads very slowly).
10. Online test review at question level: attempted versus correct with a status column and the full question text.
11. My Marks report with a test selector (PU, CT-1, CT-2, ASG-1..3) and a semester-wise percentage table.
12. Day-scholar gate pass that displays the student's attendance and number of past passes, with approver and gate-out time.
13. Hostel agreement with an accept checkbox and attendance-linked rewards.
14. Certificate request details: five types, "final-year marksheet submitted" flag, special mention and a long guidelines list; and that the request list has no status or download.
15. Document locker: 16 categories, 5 MB, specific file types, and the fact that medical, attendance-request and achievement attachments are uploaded here first.
16. Achievement categories (8) with proof picker; clubs list (14) and sports (8) with join history; College Wall composer with display date range in an iframe rich-text editor.
17. Resume builder fields, Job Inbox ("Companies Not Eligible") and assigned interview list; the central library e-resource hub (16 external links).
18. Dashboard anatomy the first study did not capture: quick-link carousel, count tiles (OAA, medical, attendance requests, online tests), ribbon shortcuts, vision carousel, vehicle registration modal and two floating banners; and the fact that several request tiles silently redirect.
19. The technology and design language: Color Admin Material theme, Roboto 13 px, the olive `#476c37` / pale `#f1f7ee` palette, Pace.js, SweetAlert2, DataTables exports, amCharts loaded but unused, dark mode hidden, ~100 assets per page, slow outliers.
