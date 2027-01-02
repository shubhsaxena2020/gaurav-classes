-- Only executed inside the fresh in-memory demo after its normal migrations and fictional seed.
set timezone = 'Asia/Kolkata';
insert into batches (id, branch_id, programme_id, name, start_date)
select md5('batch'||n)::uuid, b.branch_id, b.programme_id, 'Practice group '||n, current_date-365
from (select * from batches order by id limit 1) b, generate_series(1,12-(select count(*)::int from batches)) n;

insert into students (id,branch_id,name,phone,created_at)
select md5('pupil'||n)::uuid, (select branch_id from batches order by id limit 1),
       'Sample learner '||lpad(n::text,3,'0'), (8000000000+n)::text, current_date - n * interval '1 minute'
from generate_series(1,400-(select count(*)::int from students)) n;

with groups as (select *,row_number() over(order by id) k from batches)
insert into enrolments(id,student_id,batch_id,branch_id,joined_on,base_fee_paise,total_fee_paise)
select md5('enrol'||s.id)::uuid,s.id,b.id,b.branch_id,current_date-365,2400000,2400000
from students s join groups b on b.k = 1 + right(s.name,3)::int % 12
where s.name like 'Sample learner %';

insert into fee_instalments(enrolment_id,branch_id,seq,due_on,amount_paise)
select e.id,e.branch_id,n,current_date-120+30*n,600000
from enrolments e join students s on s.id=e.student_id, generate_series(1,4) n
where s.name like 'Sample learner %';
insert into payments(branch_id,enrolment_id,student_id,amount_paise,mode,received_on,receipt_no)
select e.branch_id,e.id,s.id,1200000,'cash',current_date-(right(s.name,3)::int%90),1000+right(s.name,3)::int
from enrolments e join students s on s.id=e.student_id where s.name like 'Sample learner %';

insert into attendance_sheets(id,branch_id,batch_id,sheet_date,roster_size,marked_by_name,created_at)
select md5(b.id::text||':'||d)::uuid,b.branch_id,b.id,current_date-d,count(e.id),'Sample teacher',current_date-d
from batches b cross join generate_series(1,365) d
join enrolments e on e.batch_id=b.id and e.joined_on<=current_date-d
group by b.id,d on conflict do nothing;
insert into attendance_exceptions(sheet_id,student_id,code)
select sh.id,e.student_id,'absent' from attendance_sheets sh join enrolments e on e.batch_id=sh.batch_id
where sh.marked_by_name='Sample teacher' and e.joined_on<=sh.sheet_date
and hashtext(sh.id::text||e.student_id::text)%10=0;
insert into attendance_monthly(batch_id,student_id,branch_id,month,classes,present,late,absent,leave,medical)
select sh.batch_id,e.student_id,sh.branch_id,to_char(sh.sheet_date,'YYYY-MM'),count(*),count(*)-count(x.code),
 count(*) filter(where code='late'),count(*) filter(where code='absent'),count(*) filter(where code='leave'),count(*) filter(where code='medical')
from attendance_sheets sh join enrolments e on e.batch_id=sh.batch_id and e.joined_on<=sh.sheet_date
left join attendance_exceptions x on x.sheet_id=sh.id and x.student_id=e.student_id
where sh.counts group by 1,2,3,4
on conflict(batch_id,student_id,month) do update set classes=excluded.classes,present=excluded.present,
 late=excluded.late,absent=excluded.absent,leave=excluded.leave,medical=excluded.medical;

with groups as (select *,row_number() over(order by id) k from batches)
insert into tests(id,branch_id,batch_id,title,status,starts_at,ends_at,duration_min,results_published_at)
select md5('paper'||n)::uuid,b.branch_id,b.id,'Sample mock '||n,'published',current_date-n,
 current_date-n+interval '1 hour',60,current_date-n+interval '2 hours'
from generate_series(1,40-(select count(*)::int from tests)) n join groups b on b.k=1+(n-1)%12;
insert into test_questions(id,test_id,branch_id,ord,subject_name,chapter,type,body,options,answer,marks)
select md5(t.id::text||n)::uuid,t.id,t.branch_id,n,'Maths','Unit '||(n%5),'mcq_single',
 'What is '||n||' plus one?', jsonb_build_array((n+1)::text,n::text),'{"options":[0]}',100
from tests t,generate_series(1,40) n where t.title like 'Sample mock %';
insert into attempts(id,test_id,student_id,batch_id,branch_id,started_at,deadline_at,submitted_at,score_hundredths,correct,wrong,skipped)
select md5(t.id::text||e.id)::uuid,t.id,e.student_id,t.batch_id,t.branch_id,t.starts_at,t.ends_at,
 t.starts_at+interval '45 minutes',100*k,k,40-k,0
from tests t join enrolments e on e.batch_id=t.batch_id
cross join lateral (select 20+abs(hashtext(e.id::text)%21) k) score where t.title like 'Sample mock %';
insert into attempt_answers(attempt_id,test_question_id,branch_id,response)
select a.id,q.id,a.branch_id,jsonb_build_object('options',jsonb_build_array((q.ord>a.correct)::int))
from attempts a join test_questions q on q.test_id=a.test_id join tests t on t.id=a.test_id
where t.title like 'Sample mock %';
insert into collections_daily(branch_id,day,mode,receipts,received_paise)
select branch_id,received_on,mode,count(*),sum(amount_paise) from payments where receipt_no>1000 group by 1,2,3
on conflict(branch_id,day,mode) do update set receipts=collections_daily.receipts+excluded.receipts,
 received_paise=collections_daily.received_paise+excluded.received_paise;
insert into test_stats(test_id,branch_id,batch_id,attempts,score_sum,highest,passed,max_marks)
select a.test_id,a.branch_id,a.batch_id,count(*),sum(a.score_hundredths),max(a.score_hundredths),count(*),4000
from attempts a join tests t on t.id=a.test_id where t.title like 'Sample mock %' group by 1,2,3;
analyze;
