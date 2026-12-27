export const questions: [string, number[], number, string][] = [
  ["37.5% of 864", [306,324,342,360], 324, "37.5% is 3/8. Divide 864 by 8, then multiply 108 by 3."],
  ["A price rises 20%, then falls 20%. Net loss (%)", [0,2,8,4], 4, "Start at 100. The price goes to 120, then drops by 24 to 96."],
  ["A ∶ B = 5 ∶ 7 and B − A = 36. Find A + B.", [216,180,252,198], 216, "Two parts make 36. All 12 parts make 12 × 18."],
  ["105² − 95²", [1000,1900,2000,2100], 2000, "Use the difference of squares. Multiply the gap, 10, by the sum, 200."],
  ["Average of 8 scores is 24. Replace 17 with 41. New average", [26,27,28,29], 27, "The total rises by 24. Share that increase across 8 scores to add 3 to the average."],
  ["(48 × 48 − 32 × 32) ÷ 16", [64,72,84,80], 80, "Factor the numerator as (48 − 32)(48 + 32). Cancel 16."],
  ["A ∶ B = 3 ∶ 4, B ∶ C = 8 ∶ 5. If A = 42, find C.", [35,28,40,56], 35, "Match B in both ratios to get 6 ∶ 8 ∶ 5. Each part is 42 ÷ 6."],
  ["85²", [7125,7325,7225,7425], 7225, "For a number ending in 5, multiply 8 by 9, then append 25."],
  ["After a 15% discount the price is 765. Original price", [875,900,880,925], 900, "85% equals 765, so 1% equals 9. Multiply by 100."],
  ["Mean of the first 15 positive multiples of 6", [42,45,51,48], 48, "The terms are equally spaced. Average the first and last, (6 + 90) ÷ 2."],
];

export function score(answers: number[]) {
  return answers.filter((choice,i)=>questions[i][1][choice]===questions[i][2]).length;
}
