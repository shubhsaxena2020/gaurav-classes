import type { Exam } from "./exam-guides";
import { Questions } from "./site";
import s from "./intro.module.css";

// Original exercises. Each solution opens independently, including without JavaScript.
const sets: Record<Exam, [string, string][]> = {
  SSC: [
    ["What is 15% of 360?", "10% is 36. Half of that is another 18, so 15% is 54."],
    ["Two numbers in the ratio 3 to 5 total 96. Find the smaller one.", "Eight equal parts make 96, so each part is 12. Three parts make 36."],
    ["How far does a cyclist travel at 18 km/h in 20 minutes?", "20 minutes is one third of an hour. Distance = 18 ÷ 3 = 6 km."],
    ["The average of 8, 12 and x is 14. Find x.", "The total is 3 × 14 = 42. Subtract 8 and 12 to get 22."],
    ["A square has area 81 cm². What is its perimeter?", "Each side is √81 = 9 cm. Four sides give 36 cm."],
  ],
  Bank: [
    ["Find the simple interest on ₹6,000 at 5% for two years.", "One year earns ₹300. Two years earn 2 × ₹300 = ₹600."],
    ["A balance rises from ₹800 to ₹920. What is the percentage rise?", "The increase is ₹120. Divide by the original ₹800 and multiply by 100 to get 15%."],
    ["A ₹1,200 bill has a 12.5% discount. How much is due?", "12.5% is one eighth. Subtract ₹150 from ₹1,200 to get ₹1,050."],
    ["Savings are ₹2,400, or 30% of income. Find income.", "10% is ₹800, so 100% is ₹8,000."],
    ["₹1,000 earns 10% compounded annually. What is the balance after two years?", "Year one ends at ₹1,100. The next 10% is ₹110, giving ₹1,210."],
  ],
  Police: [
    ["You face west and turn left twice. Which way do you face?", "The first left faces south. The second faces east."],
    ["Walk 3 km east and 4 km north. How far are you from the start in a straight line?", "The legs form a right triangle. √(3² + 4²) = 5 km."],
    ["A patrol covers 12 km in 40 minutes. Find its speed in km/h.", "40 minutes is two thirds of an hour, so 12 × 3/2 = 18 km/h."],
    ["Each term doubles and adds 1. What follows 2, 5, 11, 23?", "Double 23 to get 46. Add 1 to get 47."],
    ["A group has 48 people. Three eighths leave. How many remain?", "Five eighths remain. 48 ÷ 8 × 5 = 30."],
  ],
  Railway: [
    ["Convert 72 km/h to metres per second.", "Multiply by 5/18. The speed is 20 m/s."],
    ["A 180 m train passes a pole in 12 seconds. Find its speed.", "Only the train length counts. 180 ÷ 12 = 15 m/s."],
    ["A 200 m train crosses a 300 m bridge at 25 m/s. How long does it take?", "The front travels 500 m before the back clears the bridge. 500 ÷ 25 = 20 seconds."],
    ["Two trains approach at 40 and 50 km/h. How fast does the gap close?", "They move towards each other. Add the speeds to get 90 km/h."],
    ["At 60 km/h, how far does a train go in 45 minutes?", "45 minutes is three quarters of an hour. 60 × 3/4 = 45 km."],
  ],
  UPSSSC: [
    ["A desk clears 36 of 48 files. What fraction is complete?", "Divide both numbers by 12. The fraction is 3/4."],
    ["Which is higher, 18 out of 24 or 32 out of 40?", "18/24 = 75%. The second rate is 32/40 = 80%, so it is higher."],
    ["Cases rise from 50 to 65. What is the percentage increase?", "15 extra cases divided by the original 50 gives 0.30, or 30%."],
    ["Three offices receive 32, 41 and 47 files. Find the average.", "The total is 120. Divide by 3 to get 40 files."],
    ["Of 250 entries, 8% need correction. How many are correct?", "8% of 250 is 20. Subtract 20 to leave 230 correct entries."],
  ],
  Airforce: [
    ["A body starts from rest and accelerates at 2 m/s² for 6 seconds. Find its speed.", "With constant acceleration, speed gained = 2 × 6 = 12 m/s."],
    ["What net force accelerates 5 kg at 4 m/s²?", "Force = mass × acceleration = 5 × 4 = 20 N."],
    ["Thrust is 900 N and drag is 350 N. Find the net forward force.", "The forces oppose each other. 900 − 350 = 550 N forward."],
    ["Convert 180 km/h to metres per second.", "180 × 5/18 = 50 m/s."],
    ["How long does 1.5 km take at 50 m/s?", "Convert 1.5 km to 1,500 m. Divide by 50 to get 30 seconds."],
  ],
  TGT: [
    ["Expand 3(x + 4).", "Multiply both terms by 3 to get 3x + 12."],
    ["A pupil writes (a + b)² = a² + b². Which term is missing?", "Multiplying (a + b)(a + b) gives two copies of ab. The missing term is 2ab."],
    ["Solve 4x − 7 = 13.", "Add 7 to both sides to get 4x = 20. Divide both sides by 4 to get x = 5."],
    ["Is 1/3 greater than 1/4? Show why.", "Yes. In twelfths, 1/3 = 4/12 and 1/4 = 3/12."],
    ["A rectangle’s length doubles and its width halves. What happens to the area?", "The new area is 2 × length × width ÷ 2. The area stays the same."],
  ],
  NDA: [
    ["A right triangle has legs of 6 m and 8 m. Find the hypotenuse.", "√(6² + 8²) = √100 = 10 m."],
    ["Opposite side 6, adjacent side 8. Find the tangent of the angle.", "Tangent = opposite ÷ adjacent = 6/8 = 3/4."],
    ["What is sin² 30° + cos² 30°?", "The identity sin² θ + cos² θ = 1 holds for every angle. The answer is 1."],
    ["A tower casts a 12 m shadow when the sun is 45° above level ground. Find the height.", "Height ÷ 12 = tan 45° = 1. The tower is 12 m tall."],
    ["Find the distance between (1, 2) and (4, 6).", "The coordinate differences are 3 and 4. The distance is √(3² + 4²) = 5 units."],
  ],
};

export function Practice({ exam }: { exam: Exam }) {
  return (
    <Questions title="5-question quiz" help={<p className="mt-5"><span className={s.sample}>Sample</span><br />Try each question first. Open it to check the solution.</p>}
      items={sets[exam].map(([prompt, answer], index) => [`${index + 1}. ${prompt}`, answer])} />
  );
}
