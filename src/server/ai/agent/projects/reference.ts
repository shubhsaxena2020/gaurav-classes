// The book's own reference list: what is printed as a rule for a skill the program can prove.
// Written here, not by the model, so that a rule is never the model's opinion of itself.
// The conventions are the ones puzzles.ts solves by (tests/unit/ai-puzzles.test.ts holds them).
import type { Lesson } from "./author";
import type { Skill } from "./puzzles";

export type Reference = { title: string; lesson: Lesson };

const en: Record<Skill, Reference> = {
  "work-together": {
    title: "Working Together",
    lesson: {
      learn: "Turn days into one day's work, add the workers and turn back into days.",
      idea: "Think of one whole job, such as painting a school wall.\nIf Meera can paint it in 10 days, then in one day she paints 1/10 of it. If Kabir needs 15 days, in one day he paints 1/15. Working side by side, their one-day shares simply add: 1/10 + 1/15 = 1/6. A job done 1/6 at a time takes 6 days.\nDays can never be added, because two people do not take longer than one. Only the parts done in one day are added.\nWhen you are told how long the pair takes and how long one of them takes, subtract one day's share from the pair's share to get the other's.\nPay for a job done together is shared in the ratio of the work each does. Meera and Kabir do 1/10 and 1/15 a day, which is 3 : 2, so out of ₹500 Meera gets ₹300 and Kabir ₹200.",
      rule: ["One day's work = 1 ÷ number of days", "Together: 1/a + 1/b in one day", "Two workers: days = a × b ÷ (a + b)", "Pay is shared as b : a, the ratio of one day's work"],
      shortcut: { how: "Take the work as the smallest number both times divide. For 10 and 15 days take 30 units: the rates are 3 and 2, together 5, so 30 ÷ 5 = 6 days.", care: "The units method works for any number of workers. The formula a × b ÷ (a + b) is for two workers only." },
      traps: [
        { trap: "Averaging the times: (10 + 15) ÷ 2 = 12.5 days.", fix: "Together is always quicker than the faster worker alone." },
        { trap: "Adding the times of the three pairs when each pair is given.", fix: "The three pairs count every worker twice, so halve the total rate." },
      ],
      summary: ["Add rates, never days"],
      figure: { type: "table", head: ["Worker", "Days", "One day"], rows: [["Meera", "10", "1/10"], ["Kabir", "15", "1/15"], ["Both", "6", "1/6"]] },
    },
  },
  "work-leave": {
    title: "Leaving, Joining and Taking Turns",
    lesson: {
      learn: "Cut the job into stretches and add the work done in each.",
      idea: "When the team changes in the middle, do not use one formula for the whole job. Break the time into stretches in which the same people work.\nImran needs 20 days and Ritu 30 days. Take 60 units of work: Imran does 3 a day and Ritu 2. Suppose they start together and Ritu leaves after 6 days. Those 6 days give 6 × 5 = 30 units. Imran alone does the other 30 units at 3 a day, which is 10 days.\nIf someone leaves some days before the end, call the total time t and write the work of each person for the days that person was there.\nFor alternate days, count the work of one pair of days, then finish the last part one worker at a time. Kavya needs 12 days and Sameer 18, and they work in turn, Kavya first. Take 36 units: 3 a day and 2 a day, so 5 units in two days. Seven pairs, 14 days, give 35 units. Day 15 is Kavya's, and the 1 unit left is 1/3 of her day: 14 1/3 days in all.",
      rule: ["Work = rate × days for each stretch", "All stretches add up to the whole job", "Leaves d days early: that worker works t − d days"],
      shortcut: { how: "Use units in place of fractions: the whole job is a number that both times divide.", care: "With alternate days, check the last day: the worker may need only part of it." },
      traps: [
        { trap: "Giving the whole time to a worker who left early.", fix: "Write the number of days beside each worker first." },
        { trap: "Forgetting who starts when workers take turns.", fix: "Count the whole pairs of days first, then see whose turn the next day is." },
      ],
      summary: ["One stretch, one team", "Check that the parts add up to 1"],
      figure: { type: "table", head: ["Stretch", "Units a day", "Units"], rows: [["6 days, both", "5", "30"], ["10 days, Imran", "3", "30"]] },
    },
  },
  "work-pipes": {
    title: "Pipes, Tanks and Leaks",
    lesson: {
      learn: "Give filling pipes a plus sign and draining pipes a minus sign.",
      idea: "A pipe that fills a tank is a worker. A leak or a drain is a worker who undoes the work.\nSuppose one pipe fills a tank in 12 minutes and a drain empties it in 20 minutes. In one minute the pipe adds 1/12 and the drain takes away 1/20, so the tank gains 1/12 − 1/20 = 1/30. It therefore fills in 30 minutes.\nIf a pipe would fill a tank in 12 hours but a leak makes it take 18 hours, the leak's share is the difference: 1/12 − 1/18 = 1/36. The leak alone would empty the full tank in 36 hours.\nWhen a pipe is closed part of the way, work out the part filled until then and give the rest to the pipes still open.",
      rule: ["Inlet: + 1/time", "Outlet or leak: − 1/time", "Time to fill = 1 ÷ net part in one unit of time"],
      shortcut: { how: "Take the tank as a number of litres that all the times divide, say 60 litres for 12 and 20 minutes: 5 in, 3 out, 2 net, so 30 minutes.", fails: "A drain faster than the inlet never fills the tank; the net rate is then negative." },
      traps: [
        { trap: "Adding the drain's rate as if it filled.", fix: "Decide the sign of every pipe before adding." },
        { trap: "Mixing hours and minutes.", fix: "Change everything to one unit first." },
      ],
      summary: ["Fill plus, empty minus", "Leak = rate without it − rate with it"],
      figure: { type: "table", head: ["Pipe", "Time", "One minute"], rows: [["Inlet", "12 min", "+1/12"], ["Drain", "20 min", "−1/20"], ["Both", "30 min", "+1/30"]] },
    },
  },
  "work-days": {
    title: "Workers, Hours and Efficiency",
    lesson: {
      learn: "Measure a job in worker-days or worker-hours.",
      idea: "Twelve workers who build a wall in 10 days have put in 12 × 10 = 120 worker-days. That number is the size of the wall. Eight workers must put in the same 120, so they need 15 days.\nIf hours a day are given, multiply them in as well: workers × days × hours is the size of the job.\nEfficiency is the rate of work. A worker who is 25% more efficient does 125 units while the other does 100, so the times are in the opposite ratio, 100 to 125, or 4 to 5.\nWhen more workers join half way, first find the worker-days still left and then divide by the new team.",
      rule: ["Workers × days × hours: the same for the same work", "Rate ratio a : b means time ratio b : a", "Work left ÷ new team = days more"],
      shortcut: { how: "More workers, fewer days: multiply the days by old workers ÷ new workers.", fails: "It works only when every worker works at the same rate and the job is unchanged." },
      traps: [
        { trap: "Taking 25% more efficient to mean 25% less time.", fix: "Use the ratio: time becomes 100/125 = 4/5, a fall of 20%." },
        { trap: "Using the first team for the whole job after others join.", fix: "Split the job at the day of the change." },
      ],
      summary: ["Count the work left before you change the team", "Faster means less time, in reverse ratio"],
      figure: { type: "flow", steps: ["Size of job", "Take away work done", "Divide by new team"] },
    },
  },
  "ratio-share": {
    title: "Sharing in a Ratio",
    lesson: {
      learn: "Find the value of one part, then multiply.",
      idea: "The ratio 2 : 3 says that for every 2 parts one person gets, the other gets 3. Altogether there are 5 parts.\nTo share ₹500 in this ratio, one part is ₹500 ÷ 5 = ₹100, so the shares are ₹200 and ₹300.\nSometimes the difference is given instead of the total. The difference is also a number of parts: here 3 − 2 = 1 part.\nWhen two ratios share a person, such as A : B = 2 : 3 and B : C = 4 : 5, make B the same in both. Multiply the first by 4 and the second by 3 to get 8 : 12 : 15.",
      rule: ["One part = total ÷ sum of the parts", "Share = its parts × one part", "To join two ratios, make the common term equal"],
      shortcut: { how: "If A : B = a : b and B : C = c : d, then A : B : C = ac : bc : bd.", care: "B must be the second term of the first ratio and the first term of the second." },
      traps: [
        { trap: "Dividing the total by one of the terms: ₹500 ÷ 2.", fix: "Divide by the sum of all the parts." },
        { trap: "Reading 2 times A = 3 times B as A : B = 2 : 3.", fix: "It gives A : B = 3 : 2, because the larger multiplier has the smaller share." },
      ],
      summary: ["Parts first, money after", "Check that the shares add to the total"],
      figure: { type: "parts", rows: [{ label: "A: 2 parts", filled: 2, total: 5 }, { label: "B: 3 parts", filled: 3, total: 5 }] },
    },
  },
  "ratio-change": {
    title: "Ratios That Change",
    lesson: {
      learn: "Call the parts by a letter and write the new ratio as an equation.",
      idea: "A ratio gives sizes only in parts, so write them as 3k and 4k.\nIf 5 is added to each and the ratio becomes 4 : 5, then (3k + 5) : (4k + 5) = 4 : 5. Cross multiply: 15k + 25 = 16k + 20, so k = 5 and the numbers were 15 and 20.\nAges work the same way, since both grow by the same number of years.\nIn a mixture, look for what does not change. If only water is added, the milk stays as it was: find how much water that milk needs for the new ratio.\nFor income and spending, income − spending = saving, and you get one equation for each person.",
      rule: ["a : b means ak and bk", "(ak + x) : (bk + x) = c : d, then cross multiply", "In a mixture, keep the unchanged part fixed"],
      shortcut: { how: "When the difference of the numbers does not change, make the differences of both ratios equal and compare the parts.", fails: "It does not work when different amounts are added to the two." },
      traps: [
        { trap: "Adding the same number to the ratio itself: 3 + 5 to 4 + 5.", fix: "Add it to 3k and 4k, not to 3 and 4." },
        { trap: "Changing the milk when only water is poured in.", fix: "Write milk and water separately before and after." },
      ],
      summary: ["Write the parts with k", "Find what stays the same"],
      figure: { type: "table", head: ["", "First", "Second"], rows: [["Before", "3k = 15", "4k = 20"], ["Add 5", "20", "25"], ["Ratio", "4", "5"]] },
    },
  },
  "average-basic": {
    title: "Averages and Totals",
    lesson: {
      learn: "Move from the average to the total and back.",
      idea: "The average of a set is its total shared equally among its members.\nSo the most useful step in any average question is to find the total: total = average × number.\nIf five shops sell an average of 40 bags, together they sell 200 bags. If one shop with 60 bags is left out, the other four sell 140, an average of 35.\nWhen two groups are combined, add their totals and add their sizes. Do not average the two averages unless the groups are the same size. For example, group 1 has 30 members with an average of 40 and group 2 has 10 members with an average of 60: the totals are 1200 and 600, so the average of all 40 is 1800 ÷ 40 = 45.\nWhen an age or a number is added and the average changes, the difference between the new total and the old total is what was added.",
      rule: ["Average = total ÷ number", "Total = average × number", "Combined average = sum of totals ÷ sum of numbers"],
      shortcut: { how: "Work with distances from a round number. For 38, 41, 44 take 40: −2, +1, +4 add to 3, so the average is 40 + 1 = 41.", fails: "Keep the signs: a number below the round number counts as negative." },
      traps: [
        { trap: "Averaging 40 and 60 to get 50 when the groups have 30 and 10 members.", fix: "Use totals: (1200 + 600) ÷ 40 = 45." },
        { trap: "Forgetting that the count changes when one is removed.", fix: "Write the new number beside the new total." },
      ],
      summary: ["Average × number = total", "Totals add, averages do not"],
      figure: { type: "table", head: ["Group", "Average", "Number", "Total"], rows: [["Group 1", "40", "30", "1200"], ["Group 2", "60", "10", "600"], ["Together", "45", "40", "1800"]] },
    },
  },
  "average-change": {
    title: "When an Average Moves",
    lesson: {
      learn: "Share a change in the total among all the members.",
      idea: "If the average of 8 people rises by 2 kg, their total has risen by 8 × 2 = 16 kg.\nSo when one person is replaced and the average rises by 2 kg, the newcomer weighs 16 kg more than the person who left.\nWhen one more member joins, the total grows by the newcomer, and the count grows by one as well. With 10 players averaging 20 years, a new player who lifts the average to 21 must be 20 + 11 = 31 years old.\nFor a wrong entry, find how much the total was wrong and share that among all the entries.\nFor a batting average, call the old average x and write the total before and after the innings.",
      rule: ["Change in total = change in average × number", "Replacement: new = old + rise × number", "New member: value = old average + rise × new number"],
      shortcut: { how: "For a newcomer: old average, plus the rise for everyone including the newcomer.", fails: "Use the new count after a member joins, but the same count after a replacement." },
      traps: [
        { trap: "Adding only the rise to the old person's weight.", fix: "Multiply the rise by the number of people first." },
        { trap: "Reading the new average where the old one is asked.", fix: "Underline which innings the question asks about." },
      ],
      summary: ["A rise is shared by everyone", "Total first, then the one who changed"],
      figure: { type: "flow", steps: ["Rise in average", "× number of members", "= change in total"] },
    },
  },
  "percent-change": {
    title: "Increase, Decrease and Successive Change",
    lesson: {
      learn: "Multiply by a factor for each change, one after another.",
      idea: "A rise of 20% turns 100 into 120, so it multiplies by 1.2. A fall of 10% turns 100 into 90, so it multiplies by 0.9.\nTwo changes one after another multiply their factors: 1.2 × 0.9 = 1.08, a net rise of 8%, not 10%, because the second change works on the new amount.\nTo find the amount before a change, divide by the factor. If ₹540 is the price after a rise of 8%, the old price was ₹540 ÷ 1.08 = ₹500.\nTo return to the starting value after a rise, the fall must be measured on the larger amount, so the fall percent is smaller than the rise percent.",
      rule: ["Rise of p%: × (100 + p)/100", "Fall of p%: × (100 − p)/100", "To undo a rise of p%, fall by 100p/(100 + p) %"],
      shortcut: { how: "Net change of a% then b% = a + b + ab/100, with a fall written as a negative number.", fails: "It is for two changes only, and the base must be the amount after the first." },
      traps: [
        { trap: "Adding the two percents: +20 then −10 as +10.", fix: "Multiply the factors, or start with 100 and follow it." },
        { trap: "Taking p% off the new price to find the old one.", fix: "Divide by the factor." },
      ],
      summary: ["Each change is a multiplication", "Backwards means divide"],
      figure: { type: "ladder", start: 100, money: false, changes: [20, -10] },
    },
  },
  "percent-compare": {
    title: "Comparing With a Base",
    lesson: {
      learn: "Put the quantity after the word “than” in the denominator.",
      idea: "Every percent is measured on a base. In “A is what percent more than B”, the base is B, the quantity after “than”.\nIf A is 125 and B is 100, A is 25% more than B. But B is not 25% less than A: the gap of 25 is measured on 125, which is 20%.\nIn pass mark questions, the gap between two percents of the same maximum is a percent of that maximum. A student 5% short who misses by 30 marks took a paper of 600 marks.\nIn an election with two candidates, the margin is the winner's percent minus the loser's percent.",
      rule: ["More percent = difference ÷ smaller base × 100", "If A is p% more than B, B is 100p/(100 + p) % less than A", "Margin % = 2 × winner's % − 100"],
      shortcut: { how: "Give the base the value 100 and write the other quantity beside it.", fails: "Change the base to 100 again if the question turns the comparison round." },
      traps: [
        { trap: "Answering 25% both ways.", fix: "Find the base each time." },
        { trap: "Reading a percent of votes polled as a percent of voters on the list.", fix: "Check which total the percent is of." },
      ],
      summary: ["The base is what comes after than", "A gap in percent is a number of marks or votes"],
      figure: { type: "bar", bars: [{ label: "B", value: 100 }, { label: "A", value: 125 }] },
    },
  },
  profit: {
    title: "Cost, Marked and Selling Price",
    lesson: {
      learn: "Keep the three prices apart and know the base of each percent.",
      idea: "A shopkeeper buys at the cost price, writes the marked price on the label and sells at the selling price.\nProfit and loss percent are always measured on the cost price. Discount is always measured on the marked price.\nSuppose a bag costs ₹400, is marked 50% higher at ₹600 and sold at a discount of 20%. The selling price is ₹600 × 0.8 = ₹480 and the profit is ₹80, which is 20% of the cost.\nTo go backwards from a selling price, divide: a price of ₹480 that holds a 20% gain came from ₹480 ÷ 1.2 = ₹400.",
      rule: ["Profit % = (SP − CP) ÷ CP × 100", "Discount % = (MP − SP) ÷ MP × 100", "SP = CP × (100 + gain)/100"],
      shortcut: { how: "For a mark-up of m% and a discount of d%, the gain is m − d − md/100.", fails: "Two sales at the same price, one at p% gain and one at p% loss, always lose: they do not cancel." },
      traps: [
        { trap: "Subtracting discount from mark-up: 50 − 20 = 30% gain.", fix: "The discount is taken on the higher marked price." },
        { trap: "Finding the profit percent on the selling price.", fix: "Use the cost price as the base." },
      ],
      summary: ["Profit on cost, discount on marked price", "Backwards means divide"],
      figure: { type: "flow", steps: ["Cost ₹400", "Mark up 50%: ₹600", "Less 20%: ₹480", "Gain ₹80"] },
    },
  },
  interest: {
    title: "Simple Interest",
    lesson: {
      learn: "Use the fact that simple interest is the same every year.",
      idea: "Simple interest is charged only on the money first lent, called the principal. So each year adds the same amount.\nOn ₹5,000 at 8% a year, one year's interest is ₹400. After 3 years the interest is ₹1,200 and the amount, which is principal plus interest, is ₹6,200.\nBecause the yearly interest does not change, two amounts at different times give it at once: subtract them and divide by the number of years between.\nThen go back from either amount to the principal.",
      rule: ["SI = P × R × T ÷ 100", "Amount = P + SI", "One year's interest = difference of amounts ÷ years between"],
      shortcut: { how: "R × T is the interest as a percent of the principal: 8% for 3 years is 24%.", fails: "Do not use this for compound interest, where each year's interest earns interest too." },
      traps: [
        { trap: "Giving the amount when the interest is asked.", fix: "Read the last line again before you mark." },
        { trap: "Leaving time in months.", fix: "Write months as a fraction of a year." },
      ],
      summary: ["Same interest every year", "Amount = principal + interest"],
      figure: { type: "table", head: ["Year", "Interest", "Amount"], rows: [["0", "₹0", "₹5,000"], ["1", "₹400", "₹5,400"], ["2", "₹800", "₹5,800"], ["3", "₹1,200", "₹6,200"]] },
    },
  },
  series: {
    title: "Number Series",
    lesson: {
      learn: "Test differences first, then multiplication, then two mixed series.",
      idea: "Write the difference between each pair of neighbours under the series. If the differences are equal, the next term is one more step.\nIf the differences themselves rise evenly, as in 3, 5, 7, 9, find the next difference first.\nWhen the terms grow very fast, look for a rule such as double and add one: 3, 7, 15, 31.\nIf the numbers rise and fall in turn, read the first, third and fifth terms as one series and the second, fourth and sixth as another.",
      rule: ["Step 1: differences", "Step 2: differences of the differences", "Step 3: multiply and add, then alternate terms"],
      shortcut: { how: "Look at how fast the terms grow: slow means adding, fast means multiplying.", fails: "Check the rule on every term, not only on the first two." },
      traps: [
        { trap: "Adding the last difference once more when the differences are growing.", fix: "Continue the difference series first." },
        { trap: "Forcing one rule on two mixed series.", fix: "Read alternate terms." },
      ],
      summary: ["Differences, ratios, alternates", "A rule must fit every term"],
      figure: { type: "table", head: ["Term", "3", "7", "15", "31"], rows: [["Rule", "start", "×2+1", "×2+1", "×2+1"]] },
    },
  },
  coding: {
    title: "Letter and Number Codes",
    lesson: {
      learn: "Write letter positions and compare the word with its code letter by letter.",
      idea: "Give every letter its place number: A is 1, M is 13, Z is 26.\nWrite the word and its code one under the other. If every letter has moved the same number of places, that is the rule. After Z the count starts again at A.\nSometimes odd and even places move in opposite directions, or the word is written backwards before the letters move.\nAnother common rule swaps each letter with its opposite: A with Z, B with Y. The two positions then add to 27.\nFor a number code, add or multiply the positions and compare with the number given.",
      rule: ["A = 1, E = 5, J = 10, O = 15, T = 20, Y = 25", "Opposite letters add to 27", "After Z comes A"],
      shortcut: { how: "Remember EJOTY: 5, 10, 15, 20, 25. Any other letter is a step or two from these.", fails: "Check at least three letters: one letter can fit several rules." },
      traps: [
        { trap: "Moving every letter the same way when places alternate.", fix: "Compare each position on its own." },
        { trap: "Coding the new word with the example's letters.", fix: "Copy the rule, not the letters." },
      ],
      summary: ["Positions first", "Check reversing, alternating and opposites"],
      figure: { type: "alphabet" },
    },
  },
  direction: {
    title: "Direction Sense",
    lesson: {
      learn: "Draw the walk with north at the top and measure the net movement.",
      idea: "Draw a small cross: north up, east right, south down, west left. A right turn moves one step clockwise on this cross and a left turn one step anticlockwise. A turn back is half a circle: north becomes south.\nAfter every turn write the new heading. Then add all the movement towards the east and west, and separately towards the north and south.\nThe two net movements are the sides of a right triangle, and the straight distance is its long side.\nIn the morning the sun is in the east, so shadows fall to the west. In the evening shadows fall to the east.",
      rule: ["Right turn: N → E → S → W → N", "Distance² = (net east or west)² + (net north or south)²", "Sides 3-4-5, 5-12-13, 8-15-17"],
      shortcut: { how: "Cancel opposite walks first: 9 m north and 4 m south leave 5 m north.", care: "Cancel only opposite walks, never a north walk against an east walk. Read which point the question looks from." },
      traps: [
        { trap: "Adding all the walked lengths as the distance.", fix: "Use only the net movement in each line." },
        { trap: "Reading right as the right of the page after a turn south.", fix: "Right and left belong to the walker, not to the page." },
      ],
      summary: ["North on top, one arrow per walk", "Net east-west, net north-south, then the triangle"],
      figure: { type: "table", head: ["Facing", "Right turn", "Left turn"], rows: [["North", "East", "West"], ["East", "South", "North"], ["South", "West", "East"], ["West", "North", "South"]] },
    },
  },
  "seating-row": {
    title: "Seating in a Row",
    lesson: {
      learn: "Draw empty seats and place the surest clue first.",
      idea: "Draw as many dashes as there are people. When all face north, each person's right is towards your right on the page.\nStart with a clue that fixes a seat, such as someone at an end or third from the left. Then add clues that join a new person to someone already placed.\nIf a clue allows two positions, draw both rows and carry them forward until one of them breaks.\nRead words with care: immediately to the left means the very next seat, while second to the left leaves one seat between.",
      rule: ["Facing north: right is to your right", "Immediately = next seat", "Second to the right = one seat between"],
      shortcut: { how: "Join clues about the same person into one block, such as A B together, and slide the block.", fails: "Neighbour means either side: do not fix the side until another clue does." },
      traps: [
        { trap: "Treating “is a neighbour of” as “is to the right of”.", fix: "Keep both sides open." },
        { trap: "Stopping when one row fits the clues read so far.", fix: "Check the finished row against every clue." },
      ],
      summary: ["Fixed seats first", "Two cases are better than one guess"],
      figure: { type: "row", people: ["Asha", "Ravi", "Meena", "Kabir"] },
    },
  },
  "seating-circle": {
    title: "Seating Round a Table",
    lesson: {
      learn: "Fix one person, then count right and left the correct way.",
      idea: "In a circle there is no first seat, so place one person at the bottom of your drawing and seat the others from there.\nWhen people face the centre, a person's right is the anticlockwise direction and the left is the clockwise direction. When people face outwards it is the reverse.\nCheck this once with yourself: sit at the bottom of a circle, face the middle and see which way your right hand points.\nOpposite means half the circle away. With six people there are two seats between on each side.",
      rule: ["Facing the centre: right = anticlockwise, left = clockwise", "Facing outwards: right = clockwise, left = anticlockwise", "Opposite: half the seats away"],
      shortcut: { how: "Place opposite pairs first: they fix two seats at once.", fails: "With an odd number of people nobody sits exactly opposite." },
      traps: [
        { trap: "Using your own right on the page for a person who faces you.", fix: "Turn the page so that you look from that seat." },
        { trap: "Reading “third to the right” as two seats away.", fix: "Count one seat at a time." },
      ],
      summary: ["Centre: right is anticlockwise", "Fix one person first"],
      figure: { type: "circle", people: ["Asha", "Ravi", "Meena", "Kabir", "Neha", "Imran"] },
    },
  },
  blood: {
    title: "Blood Relations",
    lesson: {
      learn: "Draw a family tree with one line for each generation.",
      idea: "Put grandparents on the top line, parents below them and children below that. Join a married couple with a double line and drop a line to their children.\nRead one sentence at a time and add it to the tree. The name before “is” is the person being described: “Asha is the mother of Ravi” puts Asha one line above Ravi.\nNote whether each person is male or female when the word tells you. A name alone does not.\nThe brother or sister of a parent is an uncle or aunt, and so is that person's husband or wife. Their children are cousins. A husband's or wife's parents are the in-laws.",
      rule: ["Parent's brother = uncle; parent's sister = aunt", "Uncle's or aunt's child = cousin", "Brother's or sister's son = nephew; daughter = niece", "Child's husband = son-in-law; child's wife = daughter-in-law"],
      shortcut: { how: "Count generations: +1 for a parent, −1 for a child, 0 for a sibling or spouse. The total tells which line the answer is on.", fails: "The count gives the line only; you still need the sex and the side of the family." },
      traps: [
        { trap: "Answering about the second person in place of the first.", fix: "“How is A related to B” asks what A is to B." },
        { trap: "Guessing sex from a name.", fix: "Use only words like son, wife or sister." },
      ],
      summary: ["One generation, one line", "Check who is asked about"],
      figure: { type: "family", people: [{ name: "Mohan", generation: 0, spouse: "Sita" }, { name: "Sita", generation: 0 }, { name: "Ravi", generation: 1, parent: "Mohan", spouse: "Neha" }, { name: "Neha", generation: 1 }, { name: "Gita", generation: 1, parent: "Mohan" }, { name: "Tara", generation: 2, parent: "Ravi" }] },
    },
  },
  syllogism: {
    title: "Statements and Conclusions",
    lesson: {
      learn: "Accept a conclusion only if it is true in every picture the statements allow.",
      idea: "Draw each group as a circle. “All A are B” puts the A circle inside B. “Some A are B” makes the circles overlap. “No A is B” keeps them apart.\nThere is often more than one way to draw the same statements. A conclusion follows only if you cannot draw any picture that keeps the statements and breaks the conclusion.\nIn these questions every group named has at least one member, so “All A are B” also tells you that some B are A.\nIf neither conclusion follows alone, the answer is either I or II only when one of them must be true: they speak of the same two groups, and they are “All” with “Some are not” (same order), or “No” or “Some are not” with “Some” (“Some A are B” also reads “Some B are A”).",
      rule: ["All A are B → some B are A", "Some A are B → some B are A", "No A is B → no B is A", "All A are B does not mean all B are A"],
      shortcut: { how: "To reject a conclusion, try to draw one picture where it is false.", fails: "One picture where it is true proves nothing." },
      traps: [
        { trap: "Reading “All A are B” as “All B are A”.", fix: "The B circle may be much larger than the A circle." },
        { trap: "Chaining “some”: some A are B and some B are C.", fix: "The two overlaps may be in different places." },
      ],
      summary: ["Follows = true in every picture", "Either-or: All with Some not (same order), or No or Some not with Some, same two groups"],
      figure: { type: "table", head: ["Statement", "Surely also true"], rows: [["All A are B", "Some B are A"], ["Some A are B", "Some B are A"], ["No A is B", "No B is A"], ["Some A are not B", "no new statement"]] },
    },
  },
  ranking: {
    title: "Ordering and Ranking",
    lesson: {
      learn: "Draw a line, mark the known places and count with care at both ends.",
      idea: "A rank or a place in a row is a count that includes the person. If Neha is 7th from the left and 12th from the right, both counts include Neha, so the row has 7 + 12 − 1 = 18 people.\nIn the other direction, her place from the right is total − place from the left + 1.\nTo find how many stand between two people, put both places on the same side first and then take one from their difference.\nWhen two people swap places, the places stay where they are: only the names move. So one swapped person tells you both positions of one spot, and that gives the total.\nFor clues such as “taller than”, write each as A > B and join the pieces that share a name.",
      rule: ["Total = place from left + place from right − 1", "Place from right = total − place from left + 1", "Between = difference of the two places − 1 (same side)"],
      shortcut: { how: "Draw a line and write the two counts above the same person.", care: "If the question does not say which person is ahead, two arrangements may be possible." },
      traps: [
        { trap: "Adding the two places and forgetting the 1.", fix: "The person has been counted twice." },
        { trap: "Taking a place from the left as if it were from the right.", fix: "Change both to the same side before subtracting." },
      ],
      summary: ["Both ends: add and take one", "Places stay, people move"],
      figure: { type: "row", people: ["Asha", "Ravi", "Meena", "Kabir", "Neha"] },
    },
  },
  calendar: {
    title: "Calendar and Odd Days",
    lesson: {
      learn: "Count the days beyond full weeks.",
      idea: "The days of the week repeat every 7 days, so only the remainder matters. These left-over days are called odd days.\nAfter 100 days: 100 = 14 weeks and 2 days, so 100 days after a Monday is a Wednesday.\nAn ordinary year has 365 days, which is 52 weeks and 1 day: the same date moves on by one day of the week. A leap year has 2 odd days, so a date moves by two when 29 February lies in between.\nTo go from one date to another, add the days left in the first month, the full months between and the date in the last month.\nA year has the calendar of an earlier year when both begin on the same day and both are leap years or both are not.",
      rule: ["Odd days = number of days ÷ 7, keep the remainder", "Ordinary year: 1 odd day; leap year: 2", "Leap year: divisible by 4; century years by 400"],
      shortcut: { how: "Month odd days: 31-day months give 3, 30-day months give 2, February gives 0 or 1.", care: "Check whether 29 February falls between the two dates, not only whether a leap year is named." },
      traps: [
        { trap: "Counting both the first and the last date.", fix: "Count the days that pass, not the dates written." },
        { trap: "Adding 1 for a leap year whose 29 February is not crossed.", fix: "Place the dates against the end of February." },
      ],
      summary: ["Only the remainder after weeks", "Leap day counts only when crossed"],
      figure: { type: "table", head: ["Month has", "31 days", "30 days", "29 days", "28 days"], rows: [["Odd days", "3", "2", "1", "0"]] },
    },
  },
  clocks: {
    title: "Clocks: Angles and Time",
    lesson: {
      learn: "Measure both hands in degrees from 12.",
      idea: "The minute hand turns 360 degrees in 60 minutes: 6 degrees a minute. The hour hand turns 30 degrees an hour, which is half a degree a minute.\nSo at 3:20 the hour hand is at 90 + 10 = 100 degrees and the minute hand at 120 degrees. The angle is 20 degrees.\nThe minute hand gains 5 1/2 degrees a minute on the hour hand. To make the hands meet or stand at right angles, find how many degrees it must gain and divide by 5 1/2.\nA mirror image of a clock is found by taking the shown time from 11 hours 60 minutes.\nA clock that gains a few minutes an hour shows the true time plus the minutes gained in the hours passed.",
      rule: ["Hour hand: 30 × hours + minutes ÷ 2 degrees", "Minute hand: 6 × minutes degrees", "Minute hand gains 5 1/2 degrees a minute", "Mirror time = 11 : 60 − time shown"],
      shortcut: { how: "Angle = the difference between 30 × hours and 5 1/2 × minutes.", care: "If the result is more than 180 degrees, take it from 360." },
      traps: [
        { trap: "Keeping the hour hand still at the hour figure.", fix: "It moves half a degree every minute." },
        { trap: "Reading a mirror time as 12 hours minus the time, without borrowing 60 minutes.", fix: "Write 12:00 as 11:60 first." },
      ],
      summary: ["6 a minute, 30 an hour", "Gain of 5 1/2 a minute"],
      figure: { type: "table", head: ["Hands", "Degrees apart"], rows: [["Together", "0"], ["Right angle", "90"], ["Opposite", "180"]] },
    },
  },
};

const hi: Partial<Record<Skill, Reference>> = {
  "ratio-share": {
    title: "अनुपात में बाँटना",
    lesson: {
      learn: "एक भाग का मान निकालकर हर हिस्सा ज्ञात करना।",
      idea: "अनुपात 2 : 3 का अर्थ है कि एक को 2 भाग मिलें तो दूसरे को 3 भाग। कुल 5 भाग हुए।\n₹500 को इस अनुपात में बाँटें तो एक भाग ₹500 ÷ 5 = ₹100 का होगा, इसलिए हिस्से ₹200 और ₹300 होंगे।\nकभी कुल की जगह अंतर दिया होता है। अंतर भी भागों में होता है: यहाँ 3 − 2 = 1 भाग।\nजब दो अनुपातों में एक व्यक्ति साझा हो, जैसे A : B = 2 : 3 और B : C = 4 : 5, तो B को दोनों में बराबर करें। पहले को 4 से और दूसरे को 3 से गुणा करने पर 8 : 12 : 15 मिलता है।",
      rule: ["एक भाग = कुल ÷ भागों का योग", "हिस्सा = उसके भाग × एक भाग", "दो अनुपात जोड़ने के लिए साझा पद बराबर करें"],
      shortcut: { how: "यदि A : B = a : b और B : C = c : d हो, तो A : B : C = ac : bc : bd।", care: "B पहले अनुपात में दूसरा पद और दूसरे अनुपात में पहला पद होना चाहिए।" },
      traps: [
        { trap: "कुल को किसी एक पद से भाग देना: ₹500 ÷ 2।", fix: "सभी भागों के योग से भाग दें।" },
        { trap: "\"A का 2 गुना = B का 3 गुना\" से A : B = 2 : 3 समझ लेना।", fix: "इससे A : B = 3 : 2 बनता है, क्योंकि बड़े गुणक वाले का हिस्सा छोटा होता है।" },
      ],
      summary: ["पहले भाग, फिर रुपये", "हिस्सों का योग कुल के बराबर हो"],
      figure: { type: "parts", rows: [{ label: "A: 2 भाग", filled: 2, total: 5 }, { label: "B: 3 भाग", filled: 3, total: 5 }] },
    },
  },
  "ratio-change": {
    title: "बदलते अनुपात",
    lesson: {
      learn: "भागों को एक अक्षर से लिखकर नए अनुपात का समीकरण बनाना।",
      idea: "अनुपात केवल भाग बताता है, इसलिए संख्याओं को 3k और 4k लिखें।\nयदि दोनों में 5 जोड़ने पर अनुपात 4 : 5 हो जाए, तो (3k + 5) : (4k + 5) = 4 : 5। तिरछा गुणा करें: 15k + 25 = 16k + 20, इसलिए k = 5 और संख्याएँ 15 और 20 थीं।\nआयु के प्रश्न भी ऐसे ही हल होते हैं, क्योंकि दोनों की आयु समान वर्षों से बढ़ती है।\nमिश्रण के प्रश्न में देखें कि क्या नहीं बदलता। यदि केवल पानी मिलाया जाए तो दूध उतना ही रहता है: निकालें कि नए अनुपात के लिए उस दूध को कितना पानी चाहिए।\nआय और खर्च में आय − खर्च = बचत, और हर व्यक्ति के लिए एक समीकरण बनता है।",
      rule: ["a : b का अर्थ ak और bk", "(ak + x) : (bk + x) = c : d, फिर तिरछा गुणा", "मिश्रण में न बदलने वाली मात्रा को स्थिर रखें"],
      shortcut: { how: "संख्याओं का अंतर न बदले तो दोनों अनुपातों के अंतर बराबर करके भागों की तुलना करें।", fails: "दोनों में अलग-अलग मात्रा जोड़ी जाए तो यह तरीका नहीं चलता।" },
      traps: [
        { trap: "अनुपात के पदों में ही संख्या जोड़ देना: 3 + 5 और 4 + 5।", fix: "संख्या को 3k और 4k में जोड़ें।" },
        { trap: "पानी मिलाने पर दूध भी बदल देना।", fix: "पहले और बाद में दूध और पानी अलग-अलग लिखें।" },
      ],
      summary: ["भागों को k के साथ लिखें", "जो नहीं बदलता उसे पकड़ें"],
      figure: { type: "table", head: ["स्थिति", "पहली", "दूसरी"], rows: [["पहले", "3k = 15", "4k = 20"], ["5 जोड़ें", "20", "25"], ["अनुपात", "4", "5"]] },
    },
  },
  "average-basic": {
    title: "औसत और कुल योग",
    lesson: {
      learn: "औसत से कुल योग और कुल योग से औसत निकालना।",
      idea: "किसी समूह का औसत उसका कुल योग है जो सब सदस्यों में बराबर बाँट दिया गया हो।\nइसलिए औसत के हर प्रश्न में सबसे ज़रूरी कदम कुल योग निकालना है: कुल = औसत × संख्या।\nयदि पाँच दुकानें औसतन 40 थैले बेचती हैं, तो कुल 200 थैले बिके। 60 थैले वाली दुकान हटा दें तो बाकी चार ने 140 बेचे, यानी औसत 35।\nदो समूह जोड़ते समय उनके कुल और उनकी संख्या जोड़ें। समूह बराबर आकार के न हों तो दोनों औसतों का औसत न लें। जैसे समूह 1 में 30 सदस्य हैं और उनका औसत 40 है, समूह 2 में 10 सदस्य हैं और उनका औसत 60 है। कुल 1200 और 600 हुए, इसलिए सभी 40 सदस्यों का औसत 1800 ÷ 40 = 45 है।\nकोई नया सदस्य जुड़ने पर नए कुल और पुराने कुल का अंतर ही जोड़ी गई संख्या है।",
      rule: ["औसत = कुल ÷ संख्या", "कुल = औसत × संख्या", "मिला हुआ औसत = कुलों का योग ÷ संख्याओं का योग"],
      shortcut: { how: "किसी गोल संख्या से दूरी लें। 38, 41, 44 के लिए 40 लें: −2, +1, +4 का योग 3, इसलिए औसत 40 + 1 = 41।", care: "चिह्न न भूलें: गोल संख्या से छोटी संख्या ऋणात्मक गिनी जाती है।" },
      traps: [
        { trap: "30 और 10 सदस्यों वाले समूहों के औसत 40 और 60 से सीधे 50 निकालना।", fix: "कुल से चलें: (1200 + 600) ÷ 40 = 45।" },
        { trap: "एक सदस्य हटाने पर संख्या घटाना भूलना।", fix: "नए कुल के साथ नई संख्या लिखें।" },
      ],
      summary: ["औसत × संख्या = कुल", "कुल जुड़ते हैं, औसत नहीं"],
      figure: { type: "table", head: ["समूह", "औसत", "संख्या", "कुल"], rows: [["समूह 1", "40", "30", "1200"], ["समूह 2", "60", "10", "600"], ["साथ में", "45", "40", "1800"]] },
    },
  },
  "average-change": {
    title: "जब औसत बदलता है",
    lesson: {
      learn: "कुल में आए बदलाव को सब सदस्यों में बाँटकर देखना।",
      idea: "यदि 8 लोगों का औसत 2 किग्रा बढ़े, तो उनका कुल वज़न 8 × 2 = 16 किग्रा बढ़ा है।\nइसलिए जब एक व्यक्ति बदले और औसत 2 किग्रा बढ़े, तो नया व्यक्ति जाने वाले से 16 किग्रा भारी है।\nजब एक सदस्य और जुड़ता है, तो कुल भी बढ़ता है और संख्या भी एक बढ़ती है। 10 खिलाड़ियों की औसत आयु 20 वर्ष हो और नए खिलाड़ी से औसत 21 हो जाए, तो उसकी आयु 20 + 11 = 31 वर्ष है।\nगलत प्रविष्टि में देखें कि कुल कितना गलत था और उस अंतर को सब प्रविष्टियों में बाँटें।\nबल्लेबाज़ी के औसत में पुराने औसत को x मानें और पारी से पहले और बाद का कुल लिखें।",
      rule: ["कुल में बदलाव = औसत में बदलाव × संख्या", "बदली: नया = पुराना + वृद्धि × संख्या", "नया सदस्य: मान = पुराना औसत + वृद्धि × नई संख्या"],
      shortcut: { how: "नए सदस्य के लिए: पुराना औसत, और उस पर नए सदस्य सहित सबकी वृद्धि।", fails: "सदस्य जुड़े तो नई संख्या लें, सदस्य बदले तो वही संख्या।" },
      traps: [
        { trap: "पुराने व्यक्ति के वज़न में केवल औसत की वृद्धि जोड़ना।", fix: "पहले वृद्धि को लोगों की संख्या से गुणा करें।" },
        { trap: "पुराना औसत पूछा हो और नया लिख देना।", fix: "प्रश्न किस पारी के बाद का औसत पूछता है, रेखांकित करें।" },
      ],
      summary: ["वृद्धि सबमें बँटती है", "पहले कुल, फिर बदलने वाली संख्या"],
      figure: { type: "flow", steps: ["औसत में वृद्धि", "× सदस्यों की संख्या", "= कुल में बदलाव"] },
    },
  },
};

/**
 * The conventions the exams use, told to the writer and the blind solver alike: a model that has one wrong agrees
 * with itself, so they are written down here and the computable ones are tested in ai-puzzles.test.ts.
 */
export const CONVENTIONS = [
  "Facing the centre of a circle, a person's right is anticlockwise and left is clockwise; facing outwards it is the reverse.",
  "In a row facing north, a person's left is towards the left end; facing south it is the reverse.",
  "A parent's brother is an uncle, a parent's sister an aunt, their child a cousin; a son's wife is a daughter-in-law. Never guess a person's gender from a name: the question must state it.",
  "By what percent A is more than B is reckoned on B. Profit and loss percent are on the cost price, discount on the marked price; successive changes multiply.",
  "Letter positions are A = 1 to Z = 26, and the opposite letter of position n is position 27 − n.",
  "Clockwise the directions run north, east, south, west; a right turn is clockwise.",
  "An ordinary year has 1 odd day and a leap year 2; a year is a leap year if divisible by 4, a century year only if divisible by 400.",
  "The hour hand turns 0.5 degrees a minute and the minute hand 6 degrees; the angle between them is taken as 180 degrees or less.",
  "Simple interest is principal × rate × years ÷ 100. To change km/h into m/s multiply by 5/18.",
];

export function reference(skill: Skill, hindi: boolean): Reference | undefined {
  return hindi ? hi[skill] : en[skill];
}
