import { expect, test } from "vitest";

test("the two binomial squares cancel their mixed terms", () => {
  // Coefficients in the basis a², ab, b².
  const square = (x:number,y:number) => [x*x,2*x*y,y*y];
  const plus = square(1,1), minus = square(1,-1);
  const numerator=plus.map((v,i)=>v+minus[i]);
  expect(numerator).toEqual([1,0,1].map(v=>2*v));
  const a=856,b=167;
  expect([a+b,a-b]).toEqual([1023,689]);
  expect([(a+b)**2,(a-b)**2,a*a,b*b]).toEqual([1046529,474721,732736,27889]);
  expect([(a+b)**2+(a-b)**2,a*a+b*b]).toEqual([1521250,760625]);
  expect((a*a+b*b)).toBeGreaterThan(0);
  expect(1521250/760625).toBe(2);
});
