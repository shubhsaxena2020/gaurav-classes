"use client";

import { useEffect, useRef, useState } from "react";
import { questions, score } from "./questions";

export function Round() {
  const [deadline, setDeadline] = useState(0);
  const [seconds, setSeconds] = useState(60);
  const [answers,setAnswers] = useState<number[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const done = !seconds || answers.length === questions.length;
  const playing = !!deadline && !done;
  const question = questions[answers.length];
  const last=answers.length-1;
  const right=last>=0 && questions[last][1][answers[last]]===questions[last][2];

  useEffect(()=>{
    if (!playing) return;
    box.current?.focus({preventScroll:true});
    const timer = setInterval(()=>{
      setSeconds(Math.max(0, Math.ceil((deadline-Date.now())/1000)));
    },150);
    return ()=>clearInterval(timer);
  },[playing,deadline]);

  function answer(i:number,now:number) {
    if (!playing) return;
    if (now >= deadline) return setSeconds(0);
    setAnswers([...answers,i]);
  }

  return (
    <section id="round" data-playing={playing} data-seconds={seconds} data-answers={answers.join("")}>
      <div className="frame">
        <div className="copy" ref={box} tabIndex={-1} onKeyDown={e=>{
          const key="abcd".indexOf(e.key.toLowerCase());
          if (playing && e.key.length===1 && key>=0 && !e.repeat && !e.altKey && !e.ctrlKey && !e.metaKey) {
            e.preventDefault();
            answer(key,Date.now());
          }
        }}>
          <p className="caption"><i/>04 / 08 · Speed maths</p>
          <h2>{done ? "Pencils down." : "Sixty seconds."}</h2>
          {playing ? <>
            <div className="time"><span>Question {answers.length+1} of 10</span><b role="timer">{seconds} s</b></div>
            <p className="sum-text" aria-live="polite">{question[0]}</p>
            <div className="choices">{question[1].map((value,i)=>
              <button key={i} onClick={()=>answer(i,Date.now())}><b>{"ABCD"[i]}</b> {value}</button>)}</div>
            <p className="note" role="status">{last>=0 ? (right?"✓ Correct":"✗ Missed · See the shortcut after the round") : "Tap a bubble or press A, B, C or D."}</p>
          </> : <>
            {done ? <div role="status">
              <p className="sum-text">{score(answers)} / 10</p>
              <p>{answers.length} answered · {answers.length-score(answers)} incorrect · {10-answers.length} skipped</p>
              {score(answers)<questions.length && <details className="review">
                <summary>Review missed shortcuts</summary>
                <ol>{questions.map(([sum,choices,answer,hint],i)=>
                  choices[answers[i]]!==answer && <li key={sum}><b>{i+1}. {sum} → {answer}</b><br/>{hint}</li>
                )}</ol>
              </details>}
            </div> : <p>Ten questions. One minute. Tap a bubble or press A, B, C or D to mark your answer.</p>}
            <div className="actions">
              {done && <a className="action" href="/register">Get your plan <span aria-hidden>↗</span></a>}
              <button className={done?"under":"action"} onClick={()=>{
                setAnswers([]);
                setSeconds(60);
                setDeadline(Date.now()+60000);
              }}>{done?"Try again":"Start the round"}</button>
            </div>
          </>}
        </div>
        <div className="art" aria-hidden><div className="still counter">{seconds}s</div></div>
      </div>
    </section>
  );
}
