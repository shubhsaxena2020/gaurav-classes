"use client";

import { useActionState } from "react";
import { requestAdmissionAction } from "@/actions/public";
import { keepForm } from "@/components/keep-form";
import { centre, exams } from "./centre";
import s from "./intro.module.css";
import c from "./coaching.module.css";

export function Enquiry({ exam }: { exam?: string }) {
  const [state, action, pending] = useActionState(requestAdmissionAction, {});
  return (
    <section className={c.enquiry} id="enquiry">
      <div>
        <h2>{exam ? `Ask about ${exam}` : "Book a free demo class"}</h2>
        <p>The centre will call to confirm a time. You can also ask about fees and the next batch.</p>
        {exam && <a href={`tel:+91${centre.phones[0]}`}>Call {centre.phones[0]}</a>}
      </div>
      {state.ok ? (
        <p role="status">Request received. Please wait for the centre to confirm before visiting.</p>
      ) : (
        <form {...keepForm(action)}>
          <input type="hidden" name="website" />
          <label>Student name<input name="name" required minLength={2} maxLength={80} autoComplete="name" /></label>
          <label>Mobile number<input name="phone" required type="tel" autoComplete="tel" maxLength={20} /></label>
          <label>Exam
            <select name="className" defaultValue={exam ?? ""}>
              <option value="">Not sure yet</option>
              {exams.map(name => <option key={name}>{name}</option>)}
            </select>
          </label>
          <label>What do you need?
            <select name="message">
              <option>Free demo class</option>
              <option>Fees and batch timings</option>
              <option>Help choosing a course</option>
            </select>
          </label>
          {state.error && <p role="alert">{Object.values(state.fieldErrors ?? {})[0] ?? state.error}</p>}
          <button className={s.action} disabled={pending}>{pending ? "Sending…" : "Request a call"}</button>
        </form>
      )}
    </section>
  );
}
