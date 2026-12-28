import { sql } from "drizzle-orm";
import { createTestDb } from "@/db";
import { DEMO_IDS as ids } from "@/db/seed";
import { todayIST } from "@/lib/money";
import { loadAuthedUser } from "@/server/auth-core";
import { makeScope } from "@/server/scope";
import { setSwitch } from "@/server/ai/service";

// A new in-memory PGlite instance only. Each of 25 batches has 48 learners.
export async function realSizeCentre() {
  const db = await createTestDb(false);
  const branch = ids.geeta, now = new Date(), today = todayIST(now);
  await db.execute(sql`insert into branches(id,name,code,receipt_prefix) values(${branch},'Sample Centre','SC','SC')`);
  await db.execute(sql`insert into users(id,name,role,phone,password_hash) values
    (${ids.owner},'Owner','super_admin','9100000001','unused'),(${ids.adminGeeta},'Office','branch_admin','9100000002','unused'),
    (${ids.student},'Sample 1','student','9100000003','unused'),(${ids.parent},'Parent','parent','9100000004','unused')`);
  await db.execute(sql`insert into users(id,name,role,phone,password_hash)
    select case when i=1 then ${ids.teacherMath}::uuid else gen_random_uuid() end,'Tutor '||i,'teacher','92'||lpad(i::text,8,'0'),'unused' from generate_series(1,12) i`);
  await db.execute(sql`insert into user_branches select id,${branch} from users`);
  await db.execute(sql`insert into programmes(id,name) values(${ids.progBank},'Bank')`);
  await db.execute(sql`insert into batches(branch_id,programme_id,name,capacity)
    select ${branch},${ids.progBank},'Group '||i,50 from generate_series(1,25) i`);
  await db.execute(sql`insert into batch_teachers(batch_id,teacher_id) select b.id,u.id from batches b
    join users u on u.name='Tutor '||((split_part(b.name,' ',2)::int-1)%12+1)`);
  await db.execute(sql`insert into students(branch_id,name,phone,user_id)
    select ${branch},'Sample '||i,'8'||lpad(i::text,9,'0'),case when i=1 then ${ids.student}::uuid end from generate_series(1,1200) i`);
  await db.execute(sql`insert into parent_links(parent_user_id,student_id,branch_id) select ${ids.parent},id,branch_id from students where name='Sample 1'`);
  await db.execute(sql`insert into enrolments(student_id,batch_id,branch_id,joined_on,base_fee_paise,total_fee_paise)
    select s.id,b.id,b.branch_id,${today}::date-1095,1200000,1200000 from students s join batches b on b.name='Group '||((split_part(s.name,' ',2)::int-1)%25+1)`);
  await db.execute(sql`insert into fee_instalments(branch_id,enrolment_id,seq,due_on,amount_paise)
    select branch_id,id,n,${today}::date-1094+91*(n-1),100000 from enrolments cross join generate_series(1,12) n`);
  await db.execute(sql`insert into payments(branch_id,enrolment_id,student_id,amount_paise,mode,received_on,receipt_no)
    select e.branch_id,e.id,e.student_id,case when f.seq=12 then 50000 else 100000 end,'cash',
      case when f.seq=12 then ${today}::date else f.due_on end,row_number() over(order by f.seq,e.id)
    from enrolments e join fee_instalments f on f.enrolment_id=e.id`);
  await db.execute(sql`insert into attendance_sheets(branch_id,batch_id,sheet_date,roster_size)
    select branch_id,id,${today}::date-i,48 from batches cross join generate_series(0,1094) i`);
  await db.execute(sql`insert into attendance_exceptions(sheet_id,student_id,code)
    select s.id,e.student_id,'absent' from attendance_sheets s join (select batch_id,min(student_id::text)::uuid student_id from enrolments group by batch_id) e using(batch_id)`);
  await db.execute(sql`insert into tests(branch_id,batch_id,title,status,starts_at,ends_at,duration_min,created_by,results_published_at)
    select b.branch_id,b.id,'Monthly '||n,'published',now()-interval '1 day'*(n*30+1),now()-interval '1 day'*(n*30+1)+interval '1 hour',
      60,bt.teacher_id,now()-interval '1 day'*(n*30) from batches b join batch_teachers bt on bt.batch_id=b.id cross join generate_series(0,35) n`);
  await db.execute(sql`insert into test_questions(test_id,branch_id,ord,type,body,answer,marks)
    select id,branch_id,1,'numeric','One plus one','{"value":2}',100 from tests`);
  await db.execute(sql`insert into attempts(test_id,student_id,batch_id,branch_id,started_at,deadline_at,submitted_at,score_hundredths)
    select t.id,e.student_id,t.batch_id,t.branch_id,t.starts_at,t.ends_at,t.ends_at,100 from tests t join enrolments e on t.batch_id=e.batch_id`);
  await db.execute(sql`insert into homework(branch_id,batch_id,title,due_on,created_by)
    select branch_id,id,'Algebra',${today},${ids.teacherMath} from batches`);
  const scope = makeScope((await loadAuthedUser(db,ids.owner))!);
  await setSwitch(db,scope,branch,"assistant",true);
  await db.execute(sql`analyze`);
  return {db,scope,now,ip:""};
}
