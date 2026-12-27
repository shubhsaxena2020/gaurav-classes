import { expect, test } from "vitest";
import { questions, score } from "./questions";

test("ten unambiguous questions with independently checked answers", () => {
  const key = [100,90,60,12,95,44,150,792,105,129];
  expect(questions.map(q => q[2])).toEqual(key);
  questions.forEach(([, choices], i) => {
    expect(choices).toContain(key[i]);
    expect(new Set(choices).size).toBe(4);
  });
  expect(score(questions.map((q,i)=>q[1].indexOf(key[i])))).toBe(10);
});

test("wrong and unanswered questions score zero", () => {
  expect(score([])).toBe(0);
  expect(score([0,1,2])).toBe(0);
  expect(score([1,0,0])).toBe(2);
});
