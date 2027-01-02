import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";
import { ROLES, can, canAccessPath, type Permission, type Role } from "@/lib/permissions";
import { actions } from "@/server/ai/agent/actions";
import { datasetsFor } from "@/server/ai/agent/data";
import { turnTools } from "@/server/ai/agent/loop";
import { toolByName } from "@/server/ai/agent/tools";

// Exact export names, including inline server actions. No directory-wide exceptions.
const mapped: Record<string,string> = {
  saveProgrammeAction:"save_course", toggleProgrammeAction:"course_active", addSubjectAction:"add_subject",
  removeSubjectAction:"remove_subject", saveBatchAction:"save_batch", toggleBatchAction:"batch_active",
  saveStudentAction:"add_student edit_student", toggleStudentAction:"student_active", enrolAction:"enrol_student",
  moveEnrolmentAction:"move_batch", enrolmentStatusAction:"leave_batch", approveRequestAction:"approve_enquiry",
  rejectRequestAction:"reject_enquiry", saveStaffAction:"edit_staff", forgetPreferenceAction:"forget",
  generateTestAction:"generate_test", saveAttendanceAction:"mark_attendance", addSlotAction:"add_slot",
  removeSlotAction:"remove_slot", publishClosureAction:"closure", revertClosureAction:"undo_closure",
  postAnnouncementAction:"post_notice", removeAnnouncementAction:"remove_notice", republishAnnouncementAction:"republish_notice",
  moderateNoteAction:"moderate_note", shareNoteAction:"share_note", privateNoteAction:"share_note",
  recordPaymentAction:"record_fee", assignFeeAction:"assign_fee_plan", linkParentAction:"link_parent", unlinkParentAction:"unlink_parent",
  saveContactAction:"edit_contact", addKeyContactAction:"add_contact", removeKeyContactAction:"remove_contact",
  addRemarkAction:"add_remark", editRemarkAction:"edit_remark", removeRemarkAction:"remove_remark",
  createHomeworkAction:"create_homework", removeHomeworkAction:"remove_homework", setHomeworkLockAction:"lock_homework",
  setHomeworkDoneAction:"homework_done", cancelClassAction:"change_class", moveClassAction:"change_class",
  extraClassAction:"extra_class", substituteClassAction:"substitute", roomClassAction:"change_class", revertChangeAction:"undo_class",
  searchCustomers:"students", studentFees:"fees", productAction:"edit_product", updateOrder:"order_status",
  addUnitAction:"add_unit", coverUnitAction:"cover_unit", uncoverUnitAction:"cover_unit", removeUnitAction:"remove_unit",
  retargetUnitAction:"unit_date", updateTestAction:"edit_test", testPublishAction:"publish_test", removeTestAction:"remove_test",
  publishResultsAction:"test_results", startPracticeAction:"start_practice", create:"live_class", exportReportAction:"make_file",
};
// Cases that also need a screen for a subset of the operation.
const partial: Record<string,string> = {
  saveStaffAction:"New logins require /staff/new", productAction:"Create products on /products",
  searchCustomers:"Non-student customers use /bills", studentFees:"Choose a bill line on /bills",
  generateTestAction:"Source upload and review use /tests/generator", setHomeworkDoneAction:"Only the student can mark completion here",
};
const exceptions: Record<string,string> = {};
function screen(names:string,reason:string) {
  for(const name of names.split(" ")) exceptions[name]=reason;
}
screen("changePasswordAction","/account · private credentials");
screen("saveCentreAction","/centre · verify legal and tax settings");
screen("saveLetterheadAction","/centre · choose the logo picture and signature label");
screen("saveProjectLimits","/centre · the owner sets how many books staff may make a day and how large each may be");
screen("toggleStaffAction resetPasswordAction","/staff · review login access privately");
screen("issueStudentLoginAction resetStudentPasswordAction","/students · select learner and hand over credentials privately");
screen("refundAction","/fees/payments → ledger · verify the receipt and refund");
screen("savePlanAction togglePlanAction","/fees/plans · review tax and instalment schedule");
screen("closeCashAction reopenCashAction","/fees/close · count cash and reconcile at the desk");
screen("sendAssistantMessage assistantStatus assistantHistoryAction","/assistant · conversation transport and history");
screen("previewDocument","/assistant · inspect a generated document from your own chat");
screen("chatHome openChat manageChat","/assistant · choose your own conversation in Past chats");
screen("confirmAssistantAction cancelAssistantAction clearAssistantHistoryAction","/assistant · personal confirmation or cancellation");
screen("addSourceAction removeSourceAction markReviewedAction editGeneratedQuestionAction","/tests/generator · inspect original files and generated questions");
screen("applyBulkAction revertBulkAction","/timetable/bulk · review every affected class and conflict");
screen("uploadNoteAction removeNoteAction","/learn/notes · choose a local file or verify permanent removal");
screen("setAiSwitchAction","/ai · control access to the assistant");
screen("draftRemindersAction","/fees/reminders · review the recipient list and channel");
screen("generateMcqAction approveDraftAction rejectDraftAction","/tests/ai · legacy draft review queue");
screen("loadSection","/dashboard, /portal · loads the lower part of the same page");
screen("saveProgressAction","/learn · measured playback position");
screen("draftLesson","/classes · live lesson controls");
screen("cancelLiveClassAction","/classes · open the planned class and confirm the cancellation");
screen("askStudy decideCard","/study · guided lesson or personal decision on a card");
screen("uploadImportAction confirmImportAction cancelImportAction advanceImportAction","/imports · review files, columns and import jobs");
screen("requestAdmissionAction","/register · public application and consent");
screen("postWinAction removeWinAction republishWinAction","/wins · review permission to publish a student result");
screen("uploadDocumentAction removeDocumentAction setDocumentStatusAction","/documents · inspect the original and verify identity");
screen("paletteSearchAction","Command palette · interactive navigation");
screen("loginAction logoutAction setChildAction","/login or profile menu · authenticate or switch identity");
screen("siteAction","Public website · visitor conversation");
screen("checkout submitReference track","/store or /shop · buyer details, payment reference and order token");
screen("submitBill updateBill","/bills · verify stock, settlement or reversal");
screen("addQuestionAction updateQuestionAction removeQuestionAction importQuestionsAction","/tests/bank · inspect source, question and answer key");
screen("createTestAction queueBoardAction","/tests · select questions or start the live board");
screen("startAttemptAction syncAttemptAction","/learn/tests · timed student exam and answer sync");
screen("enterDemo signInDemo runDemoStep","/demo · demo access and guided steps");
screen("disconnect createMeetLink loadBroadcasts revealStream","/classes · Google consent, account selection and private stream credentials");
screen("runCheck","/system/live · owner initiates a provider check or test message");
screen("consent","/notifications · record recipient consent");
screen("remakeFileAction anotherSetAction onlineDraftAction","/assistant · use the original file card to regenerate or choose test dates");

const pages: Record<string,string> = {
  dashboard:"students fees payments batch_attendance insights", portal:"teacher_work classes", home:"classes homework fees results",
  admissions:"enquiries approve_enquiry reject_enquiry", approvals:"requests decide_request", requests:"requests ask_leave request_document withdraw_request",
  attendance:"attendance batch_attendance mark_attendance", students:"students enrolments person_report add_student edit_student move_batch",
  batches:"batches enrolments save_batch", programmes:"courses save_course", staff:"staff teachers person_report edit_staff",
  fees:"fees instalments payments record_fee", "fees/plans":"fee_plans assign_fee_plan", "fees/close":"cash_close",
  "fees/payments":"payments", "fees/dues":"fees insights", "fees/reminders":"fees send_reminder", receipts:"payments",
  learn:"study_material", "learn/notes":"notes share_note", "learn/tests":"results topics start_practice",
  "learn/attendance":"attendance", "learn/fees":"fees", "parent/results":"results topics", "parent/fees":"fees", "parent/attendance":"attendance",
  statement:"fees payments instalments", timetable:"timetable classes add_slot change_class", "timetable/closures":"closures closure",
  calendar:"classes timetable closures", classes:"live_classes live_class live_joins live_attendance", live:"live_classes live_joins",
  content:"study_material write_notes publish_material", homework:"homework submissions create_homework homework_done",
  syllabus:"syllabus add_unit cover_unit", tests:"tests test_results topics create_paper edit_test publish_test",
  "tests/generator":"generate_test list_paper_sources", progress:"results attendance test_results person_report", feedback:"teacher_work",
  announcements:"announcements post_notice", notifications:"announcements unseen", notices:"notices", inbox:"inbox", notes:"note_reviews moderate_note",
  contacts:"contacts edit_contact", remarks:"remarks add_remark", products:"products stock edit_product", orders:"orders order_status",
  bills:"bills", reports:"query_data make_chart make_file person_report", assistant:"query_data person_report make_file", brief:"insights",
  study:"study_help",
};
const publicActions=new Set("loginAction requestAdmissionAction siteAction checkout submitReference track enterDemo signInDemo runDemoStep".split(" "));
function allowed(name:string,body:string,role:Role) {
  if (publicActions.has(name)) return true;
  if (/^(uploadNote|removeNote|shareNote|privateNote|saveProgress|startAttempt|startPractice|syncAttempt|setHomeworkDone)Action$/.test(name)) return role==="student";
  if (["addRemarkAction","editRemarkAction"].includes(name)) return role==="teacher";
  if (name==="republishAnnouncementAction") return can(role,"students.manage");
  if (name==="runCheck") return role==="super_admin";
  if (name==="setChildAction") return role==="parent";
  if (/^(upload|remove)DocumentAction$/.test(name)) return can(role,"requests.make");
  if (name==="setDocumentStatusAction" || name==="substituteClassAction") return can(role,"students.manage");
  if (name==="create" || /^(disconnect|createMeetLink|loadBroadcasts|revealStream)$/.test(name)) return can(role,"live.host");
  if (/UnitAction$/.test(name)) return can(role,"syllabus.manage");
  if (["anotherSetAction","onlineDraftAction"].includes(name)) return can(role,"tests.manage");
  const guard=body.match(/(?:requirePerm|staffRun|familyRun)\("([^"]+)"/)?.[1];
  return !guard || can(role,guard as Permission);
}

function inventory() {
  const routes:string[]=[];
  const entries:{file:string;name:string;body:string}[]=[];
  for(const f of readdirSync("src",{recursive:true,encoding:"utf8"}).sort()) {
    const file=f.replaceAll("\\","/");
    if(!/\.[jt]sx?$/.test(file)) continue;
    if(/^app\/(.*\/)?page\.tsx$/.test(file) || file==="pages/home.tsx") routes.push(file);
    const source=readFileSync("src/"+file,"utf8");
    if(!source.includes("use server")) continue;
    const ast=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true);
    const directive=(n:ts.Statement|undefined)=>!!n && ts.isExpressionStatement(n) && ts.isStringLiteral(n.expression) && n.expression.text==="use server";
    const moduleWide=directive(ast.statements[0]);
    const add=(name:string,n:ts.Node)=>entries.push({file,name,body:n.getText(ast)});
    function visit(n:ts.Node) {
      const exported=moduleWide && ts.canHaveModifiers(n) && ts.getModifiers(n)?.some(m=>m.kind===ts.SyntaxKind.ExportKeyword);
      if (exported && ts.isVariableStatement(n)) for(const d of n.declarationList.declarations) add(d.name.getText(ast),d);
      if (exported && ts.isExportDeclaration(n) && !n.isTypeOnly) {
        if(!n.exportClause || !ts.isNamedExports(n.exportClause)) throw Error("Review server exports in "+file);
        for(const e of n.exportClause.elements) if(!e.isTypeOnly) add(e.name.text,e);
      }
      if(ts.isFunctionDeclaration(n)||ts.isFunctionExpression(n)||ts.isArrowFunction(n)||ts.isMethodDeclaration(n)) {
        const inline=n.body && ts.isBlock(n.body) && directive(n.body.statements[0]);
        if((exported || inline) && !(moduleWide && ts.isVariableDeclaration(n.parent))) {
          const name=n.name?.getText(ast) ?? (ts.isVariableDeclaration(n.parent)?n.parent.name.getText(ast):"default");
          add(name,n);
        }
      }
      ts.forEachChild(n,visit);
    }
    visit(ast);
  }
  return {routes,entries};
}

it("accounts for every page and server action, with role-specific tools or an explicit screen reason",()=>{
  const {routes,entries}=inventory();
  const names=entries.map(e=>e.name);
  expect(names.length).toBeGreaterThan(100);
  for (const reason of Object.values(exceptions)) expect(reason.trim().length).toBeGreaterThan(10);
  expect(new Set(names).size).toBe(names.length);
  expect(names.filter(n=>!Object.hasOwn(mapped,n)&&!Object.hasOwn(exceptions,n))).toEqual([]);
  expect([...Object.keys(mapped),...Object.keys(exceptions)].sort()).toEqual([...names].sort());
  const known=new Set([...actions.map(a=>a.name),...ROLES.flatMap(role=>datasetsFor(role).map(d=>d.name))]);
  for(const value of [...Object.values(mapped),...Object.values(pages)]) for(const key of value.split(" "))
    expect(known.has(key)||!!toolByName(key),key).toBe(true);
  const open=toolByName("open_page")!;
  const lines=["# Dashboard coverage", "",
    routes.length+" pages and "+entries.length+" server actions from the current source. The five role columns show the available assistant tools, datasets and changes. A dash means the role lacks access. Public pages and visitor actions are open outside dashboard chat.",
    "", "Screen means the page handles the task. Study means the guarded study flow handles a family change. Detail screens still require an authorised record. A page row lists related operations. The action table specifies individual exceptions.",
    "", "## Pages", "", "| Route | Owner | Reception | Teacher | Student | Parent |","|---|---|---|---|---|---|"];
  const tools=ROLES.map(role=>new Set(turnTools(role).map(t=>t.name)));
  const datasets=ROLES.map(role=>new Set(datasetsFor(role).map(d=>d.name)));
  function offered(keys:string,role:Role,i:number) {
    return keys.split(" ").flatMap(k=>{
      const a=actions.find(x=>x.name===k);
      if(a?.allowed(role)) return [tools[i].has("do_action")?k:"Study "+k];
      if(tools[i].has(k) || (tools[i].has("query_data") && datasets[i].has(k))) return [k];
      return [];
    }).join(", ");
  }
  for(const f of routes) {
    const page=f==="pages/home.tsx"?"home":f.replace(/^app\/(?:\(app\)\/)?/,"").replace(/(?:^|\/)page\.tsx$/,"");
    const key=Object.keys(pages).filter(k=>page===k||page.startsWith(k+"/")).sort((a,b)=>b.length-a.length)[0];
    const cells=ROLES.map((role,i)=>{
      if(!f.includes("(app)") && !["plan","home"].includes(page)) return "Public screen";
      if(page==="home" ? !["student","parent"].includes(role) : !canAccessPath(role,"/"+page)) return "–";
      if(page==="branches") return "Redirect to centre";
      if(page==="portal" && role!=="teacher") return "Redirect to home";
      if(page==="system/live" && role!=="super_admin") return "–";
      if(page.startsWith("learn") && role!=="student") return "Student screen";
      const route=open.schema.safeParse({page}).success ? "open_page" : "Screen";
      return [offered(pages[key]??"",role,i),route].filter(Boolean).join(" · ");
    });
    lines.push("| /"+page+" | "+cells.join(" | ")+" |");
  }
  lines.push("","## Server actions","","| Source and function | Owner | Reception | Teacher | Student | Parent | Screen reason or limit |","|---|---|---|---|---|---|---|");
  for(const {name,file,body} of entries) {
    const cells=ROLES.map((role,i)=>{
      if(!allowed(name,body,role)) return "–";
      if(publicActions.has(name)) return "Public screen";
      return offered(mapped[name]??"",role,i) || (exceptions[name]?"Screen":"Screen only for this role");
    });
    lines.push("| "+file+" · "+name+" | "+cells.join(" | ")+" | "+(exceptions[name]??partial[name]??"")+" |");
  }
  if(process.env.GC_COVERAGE==="1") writeFileSync("../gc-logs/ai-coverage.md",lines.join("\n")+"\n");
},30000);
