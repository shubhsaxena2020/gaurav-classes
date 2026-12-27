import { expect, test } from "vitest";
import { questions, score } from "./questions";

const key=[.375*864,100-120*.8,36/(7-5)*(5+7),105**2-95**2,(8*24-17+41)/8,
  (48**2-32**2)/16,42*4/3*5/8,85**2,765/.85,Array.from({length:15},(_,i)=>(i+1)*6).reduce((a,b)=>a+b)/15];

test("each of the ten questions has one independently computed answer",()=>{
  expect(questions).toHaveLength(10);
  questions.forEach(([,options,answer,hint],i)=>{
    expect(answer).toBe(key[i]);
    expect(options).toHaveLength(4);
    expect(new Set(options).size).toBe(4);
    expect(options).toContain(key[i]);
    expect(hint).toBeTruthy();
  });
  expect(score(questions.map((q,i)=>q[1].indexOf(key[i])))).toBe(10);
});

test("wrong and unanswered questions score zero",()=>{
  expect(score([])).toBe(0);
  expect(score([0,1,2])).toBe(0);
  expect(score([1,3,2])).toBe(2);
});
