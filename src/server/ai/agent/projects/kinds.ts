// Every type of question the program can make: what it is called, the rule that solves it, and the linked steps it
// takes. The order in each list is the order of the makers in puzzles.ts.
//
// The level is read from the steps, not typed by hand. Count the linked steps, and one more for a twist (the
// question works backwards, hides a condition or changes the base): up to 2 is easy, 3 is exam level, 4 or more is
// a challenge. At exam level and above at least two wrong options must be the result of a real mistake (tested).
import type { Level, Skill } from "./puzzles";

export type Kind = {
  name: string;
  rule: string;
  /** the linked steps a student takes */
  steps: string[];
  twist: boolean;
  hi?: { name: string; rule: string };
};

const k = (name: string, rule: string, steps: string, twist = false, hi?: [string, string]): Kind => ({
  name,
  rule,
  steps: steps.split("|"),
  twist,
  ...(hi ? { hi: { name: hi[0], rule: hi[1] } } : {}),
});

export const levelOf = (kind: Kind): Level => {
  const score = kind.steps.length + Number(kind.twist);
  return score <= 2 ? 1 : score === 3 ? 2 : 3;
};

export const KINDS: Record<Skill, Kind[]> = {
  "work-together": [
    k("Two workers together", "One day together = 1/a + 1/b; the days needed are 1 ÷ that sum.", "add the one-day shares|turn the sum into days"),
    k("One worker from the pair", "Other worker's one day = 1/(days together) − 1/(days of the known worker).", "one-day share of the pair|take away the known share|turn into days"),
    k("What is left after some days", "Work left = 1 − days worked × (1/a + 1/b).", "add the one-day shares|multiply by the days|take from 1"),
    k("Three pairs of workers", "Add the three pair shares and halve the total: that is one day of all three.", "write the three pair shares|add them|halve|turn into days"),
    k("Sharing the pay", "Pay is shared in the ratio of one day's work: 1/a : 1/b = b : a.", "one-day shares|their ratio|share the money"),
  ],
  "work-leave": [
    k("Part left after one worker", "Part left = 1 − (days worked ÷ days needed).", "part done|take from 1"),
    k("A worker leaves early", "Take away the work done together; divide what is left by the share of the one who stays.", "work done together|work left|divide by one share"),
    k("A worker joins later", "Add two stretches: the days alone, then the days together.", "part done alone|days for the rest together|add the stretches"),
    k("Leaving before the end", "If the whole job takes t days and a worker leaves d days early, that worker works t − d days.", "days worked by each|one equation in t|solve it", true),
    k("Working on alternate days", "Count the work of one pair of days, take whole pairs, then give the last part one worker at a time.", "work of a pair of days|whole pairs|the last part, worker by worker", true),
  ],
  "work-pipes": [
    k("Two filling pipes", "Both filling: add the parts filled in one minute, then turn the sum into minutes.", "add the rates|turn into time"),
    k("A pipe and a drain", "A filling pipe is plus and a drain is minus: net rate = 1/a − 1/b.", "give each pipe a sign|net rate|turn into time"),
    k("Finding the leak", "Leak's rate = rate without the leak − rate with the leak.", "the two rates|take one from the other", true),
    k("One pipe closed part way", "Find the part filled while both are open; the pipe left open fills the rest.", "part filled by both|the part left|time for one pipe|add the two times"),
    k("Two inlets and an outlet", "Net rate = 1/a + 1/b − 1/c; the time is 1 ÷ net rate.", "sign of each pipe|net rate|turn into time"),
  ],
  "work-days": [
    k("Workers and days", "Workers × days is the same for the same job.", "size of the job|divide by the new workers"),
    k("Workers, days and hours", "Workers × days × hours a day is the same for the same job.", "job in worker-hours|worker-hours a day|divide"),
    k("A more efficient worker", "Efficiencies in the ratio a : b need days in the ratio b : a.", "ratio of efficiency|turn it round for days", true),
    k("So many times as fast", "Give the slower worker 1 unit a day and the faster one that many times as much.", "units a day|size of the job|days for one worker"),
    k("More workers join", "Find the worker-days still left and divide them by the new team.", "work done|work left|new team|divide"),
  ],
  "ratio-share": [
    k("Sharing a sum", "One part = total ÷ sum of the parts; each share = its parts × one part.", "one part|one share", false, ["कुल को बाँटना", "एक भाग = कुल ÷ भागों का योग; हिस्सा = उसके भाग × एक भाग।"]),
    k("When the difference is given", "The difference of the shares is the difference of their parts.", "one part from the difference|total", false, ["अंतर दिया हो", "हिस्सों का अंतर, भागों के अंतर के बराबर होता है।"]),
    k("Joining two ratios", "Make the common term equal in both ratios, then share.", "make the middle term equal|sum of the parts|one part|the share asked", false, ["दो अनुपात जोड़ना", "दोनों अनुपातों में साझा पद बराबर करें, फिर बाँटें।"]),
    k("Equal multiples of the shares", "If a × P = b × Q = c × R, then P : Q : R = 1/a : 1/b : 1/c.", "turn the multiples into a ratio|sum of the parts|one part|the share asked", false, ["हिस्सों के बराबर गुणज", "a × P = b × Q = c × R हो, तो P : Q : R = 1/a : 1/b : 1/c।"]),
    k("Coins in a ratio", "Write the coins as ak, bk and ck and add their values.", "value in terms of k|find k|count the coins", false, ["अनुपात में सिक्के", "सिक्कों को ak, bk, ck लिखकर उनका मूल्य जोड़ें।"]),
  ],
  "ratio-change": [
    k("Number of one group", "Girls = total × girls' parts ÷ sum of the parts.", "one part|the group asked", false, ["एक समूह की संख्या", "समूह = कुल × उसके भाग ÷ भागों का योग।"]),
    k("Adding to both numbers", "Write the numbers as ak and bk, add, and cross multiply the new ratio.", "write with k|cross multiply|find the number", false, ["दोनों में जोड़ना", "संख्याएँ ak और bk लिखें, जोड़ें और नए अनुपात पर तिरछा गुणा करें।"]),
    k("Ages after some years", "Both ages grow by the same number of years.", "write the ages with k|cross multiply|find the age", false, ["कुछ वर्ष बाद की आयु", "दोनों की आयु समान वर्षों से बढ़ती है।"]),
    k("Adding water to a mixture", "Only water is added, so the milk stays the same.", "milk and water now|water needed for the same milk|water to add", true, ["मिश्रण में पानी मिलाना", "केवल पानी मिलाने पर दूध उतना ही रहता है।"]),
    k("Income, spending and saving", "Income − spending = saving: one equation for each person.", "two equations|solve them|the income asked", true, ["आय, खर्च और बचत", "आय − खर्च = बचत; हर व्यक्ति का एक समीकरण।"]),
  ],
  "average-basic": [
    k("Average of a list", "Average = total ÷ number.", "total|divide", false, ["सूची का औसत", "औसत = कुल ÷ संख्या।"]),
    k("One number removed", "Number removed = old total − new total.", "old total|new total|take the difference", false, ["एक संख्या हटाना", "हटाई गई संख्या = पुराना कुल − नया कुल।"]),
    k("Two groups together", "Combined average = sum of the totals ÷ sum of the numbers.", "two totals|add totals and numbers|divide", false, ["दो समूह साथ में", "मिला हुआ औसत = कुलों का योग ÷ संख्याओं का योग।"]),
    k("Overlapping groups", "The middle number is counted in both groups: add the two totals and take away the total of all.", "totals of both groups|total of all|take the difference", true, ["साझा सदस्य वाले समूह", "बीच की संख्या दोनों समूहों में गिनी जाती है: दोनों कुल जोड़कर पूरा कुल घटाएँ।"]),
    k("One more member with a higher value", "Value added = new total − old total.", "old total|new total|take the difference", false, ["बड़े मान वाला नया सदस्य", "जुड़ा मान = नया कुल − पुराना कुल।"]),
  ],
  "average-change": [
    k("One member replaced", "Newcomer = the person who left + rise in average × number.", "change in total|add it to the old value", true, ["एक सदस्य बदलना", "नया = पुराना + औसत की वृद्धि × संख्या।"]),
    k("Batting average", "Call the old average x and write the total before and after the innings.", "equation in x|find the old average|add the rise", false, ["बल्लेबाज़ी का औसत", "पुराना औसत x मानें और पारी से पहले और बाद का कुल लिखें।"]),
    k("A wrong entry", "Correct average = old average + (right value − wrong value) ÷ number.", "error in the total|share it among all|correct the average", false, ["गलत प्रविष्टि", "सही औसत = पुराना औसत + (सही मान − गलत मान) ÷ संख्या।"]),
    k("A new member lowers the average", "New member = new total − old total.", "old total|new total|take the difference", false, ["नए सदस्य से औसत घटना", "नया सदस्य = नया कुल − पुराना कुल।"]),
    k("How many in the other group", "Total above the average equals total below it.", "excess of one group|shortfall of the other|make them equal|solve", false, ["दूसरे समूह में कितने", "औसत से ऊपर का कुल, औसत से नीचे के कुल के बराबर होता है।"]),
  ],
  "percent-change": [
    k("One rise", "A rise of p% multiplies by (100 + p)/100.", "find the increase|add it"),
    k("Rise, then discount", "Multiply the two factors, one after the other.", "first change|second change on the new amount|net change"),
    k("The amount before two changes", "Divide the final amount by both factors.", "factor of each change|multiply the factors|divide back", true),
    k("The fall that undoes a rise", "The fall is measured on the larger amount: 100p/(100 + p) %.", "new value|fall on the new base", true),
    k("Growth over two years", "Each year multiplies the new amount.", "after the first year|after the second year"),
  ],
  "percent-compare": [
    k("More than and less than", "The base is the quantity after the word than.", "take one as 100|compare on the other base", true),
    k("Pass marks", "A gap between two percents is that percent of the maximum marks.", "gap in percent|maximum marks|second gap|turn it into marks"),
    k("Votes in an election", "Margin % = winner's % − loser's %.", "loser's percent|margin percent|total votes"),
  ],
  profit: [
    k("Selling price from cost", "SP = CP × (100 + gain)/100.", "find the profit|add it"),
    k("Mark-up and discount", "Discount is on the marked price; profit is on the cost.", "marked price|selling price|profit on cost"),
    k("New price for a gain", "First go back to the cost price, then apply the gain.", "cost from the loss|price for the gain", true),
    k("Two sales at one price", "Find both cost prices and compare the totals.", "first cost|second cost|compare the totals", true),
    k("Cost from discount and gain", "Selling price first; then divide by (100 + gain)/100.", "selling price|go back to cost", true),
  ],
  interest: [
    k("Simple interest", "SI = P × R × T ÷ 100.", "put the values in the formula"),
    k("Two amounts", "One year's interest = difference of amounts ÷ years between.", "interest between|one year's interest|take it from the amount"),
    k("Finding the rate", "R = SI × 100 ÷ (P × T).", "find the interest|turn the formula round", true),
  ],
  series: [
    k("Equal steps", "Same difference every time: add it once more.", "add the difference"),
    k("Growing differences", "Write the differences, then the differences of those.", "differences|how the differences grow|extend the series"),
    k("Multiply and add", "Test previous × k + c on every term.", "find the multiplier|find what is added|apply it"),
    k("Two series taking turns", "Read the odd places and the even places as separate series.", "split into two series|rule of each|pick the right one", true),
  ],
  coding: [
    k("Every letter moves", "Write both words and count how far each letter moved.", "find the move|apply it"),
    k("Reversed, then moved", "Check whether the code reads the word backwards.", "reverse the word|move each letter", true),
    k("Moves that alternate", "Compare odd places and even places separately.", "rule for odd places|rule for even places|apply both", true),
    k("A number for a word", "Add the letter positions, then look for the same sum rule in both examples.", "letter positions|rule from two examples|apply it"),
    k("Opposite letters", "Opposite letters have positions that add to 27.", "see the opposite pairs|apply to the new word", true),
  ],
  direction: [
    k("Facing after turns", "Follow one turn at a time on the compass cross; turning back is half a circle.", "follow the turns"),
    k("Distance from the start", "Distance = √((east or west movement)² + (north or south movement)²).", "net east-west|net north-south|the triangle"),
    k("Distance and direction", "Find both net movements: they give the distance and the direction.", "net east-west|net north-south|distance|direction"),
    k("Direction of the start", "The direction of the start from the end is the opposite of the walk's net direction.", "net east-west|net north-south|turn the direction round", true),
    k("Shadows", "Morning shadows fall to the west, evening shadows to the east.", "where the sun is|where the shadow falls|which way the person faces"),
    k("Two walkers", "Find where each one stands from the common start, then join the two points.", "first position|second position|distance between them"),
    k("Places on a map", "Mark the places one after another and read the last from the first.", "mark each place|net movements|direction asked"),
    k("Turns in degrees", "Add clockwise turns, take away anticlockwise turns, drop full circles of 360 degrees.", "add the clockwise turns|take away the others|read the compass"),
  ],
  "seating-row": [
    k("A short row", "Place the fixed seat first, then join the others.", "place a fixed clue|join the rest"),
    k("A row with several clues", "Carry two cases forward until one of them breaks.", "place a fixed clue|join a second clue|join the rest"),
    k("A long row", "Keep every possible row until a clue removes it.", "place a fixed clue|build cases|remove the broken cases|read the answer"),
  ],
  "seating-circle": [
    k("A small table", "Fix one person; facing the centre, right is anticlockwise.", "fix one person|place the rest"),
    k("A table with several clues", "Fix one person and carry the cases forward.", "fix one person|place the linked pairs|complete the table"),
    k("A table with many clues", "Check which way each person faces before counting.", "which way is right|build cases|remove the broken cases|read the answer"),
  ],
  blood: [
    k("A family chain of two links", "One line of the tree for each generation.", "draw the two links|read the relation"),
    k("A family chain of three links", "Add one sentence at a time to the tree.", "first link|second and third links|read the relation"),
    k("A family chain of four links", "Check who is asked about before you read the tree.", "first two links|third link|fourth link|read the relation"),
  ],
  syllogism: [
    k("What one statement tells you", "All A are B gives Some B are A; Some A are B gives Some B are A; No A is B gives No B is A.", "read the statement|turn it round"),
    k("Two conclusions, three groups", "Test each conclusion on its own.", "join the statements|test I|test II"),
    k("Two conclusions, four groups", "Follow the chain from one group to the next.", "join two statements|add the third|test I|test II"),
    k("Either one or the other", "If neither follows alone, All goes with Some not (same order), and No or Some not goes with Some, about the same two groups.", "test I|test II|check that the two deny each other", true),
    k("Which conclusion follows", "Only a conclusion true in every picture follows.", "join the statements|test the choices|keep the sure one"),
    k("Which can never be true", "A conclusion can never be true when its opposite follows.", "join the statements|find the opposite that follows|match the choice", true),
    k("Which can be true", "A possibility needs only one picture that keeps all the statements.", "join the statements|rule out the impossible|keep the possible one"),
  ],
  ranking: [
    k("Total from two positions", "Total = position from one end + position from the other end − 1.", "add the positions|take away 1"),
    k("Position from the other end", "Other position = total − position + 1.", "take from the total|add 1"),
    k("People in between", "Bring both positions to the same end, subtract, then take away 1.", "same end for both|difference of positions|take away 1"),
    k("Two people swap places", "After a swap each one stands exactly where the other stood.", "read what the swap tells|total of the row|the other position", true),
    k("Order from comparisons", "Join the comparisons into one line from the most to the least.", "join two comparisons|join the rest|read the place"),
  ],
  calendar: [
    k("A day after some days", "Only the remainder after dividing by 7 moves the day.", "remainder by 7|count on"),
    k("Another date in the same year", "Count the days between the dates and keep the remainder by 7.", "days between|remainder by 7|count on"),
    k("The same date in a later year", "An ordinary year moves the day by 1; a 29 February in between moves it by 1 more.", "one day for each year|one more for each 29 February|count on", true),
    k("Today, yesterday, tomorrow", "Fix today first, then count from it.", "find today|move as asked|name the day"),
    k("The year with the same calendar", "The calendar repeats when 1 January falls on the same day and the leap-year type matches.", "odd days of each year|add them to a multiple of 7|check the leap year", true),
  ],
  clocks: [
    k("Angle between the hands", "Angle = difference between 30 × hours + minutes ÷ 2 and 6 × minutes; take the smaller angle.", "place of the hour hand|place of the minute hand|take the difference"),
    k("When the hands meet", "The minute hand gains 5.5 degrees on the hour hand every minute.", "gap at the start of the hour|gain each minute|time needed", true),
    k("The time in a mirror", "Mirror time = 11 h 60 min − real time.", "take from 11:60"),
    k("A clock that gains", "Count the true hours passed, then add the gain for those hours.", "true hours passed|total gain|add to the true time"),
    k("Hands at right angles", "Find the gap in degrees to be closed or opened and divide by 5.5.", "gap at the start of the hour|gap to make|time needed", true),
  ],
};
