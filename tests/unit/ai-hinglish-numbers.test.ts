import { expect, it } from "vitest";
import { inDigits } from "@/server/ai/agent/spoken";

// Every number from 21 to 99 in the usual Roman spelling, in order, then other spellings people type.
const usual = ("ikkis bais teis chaubis pachis chabbis sattais atthais untis tees ikattis battis tentis chautis paintis chattis saintis adtis untalis chalis " +
  "iktalis bayalis tentalis chawalis paintalis chiyalis saintalis adtalis unchas pachas ikyavan bavan tirpan chauvan pachpan chappan sattavan atthavan unsath saath " +
  "iksath basath tirsath chausath painsath chiyasath sadsath adsath unhattar sattar ikhattar bahattar tihattar chauhattar pachattar chihattar satattar athattar unasi assi " +
  "ikyasi bayasi tirasi chaurasi pachasi chiyasi sattasi athasi navasi nabbe ikyanve banve tiranve chauranve pachanve chiyanve sattanve atthanve ninyanve").split(" ");
const others: [string, number][] = [["ikkees", 21], ["baees", 22], ["teees", 23], ["chobis", 24], ["pachees", 25], ["pacchis", 25], ["chhabbis", 26], ["sattaees", 27],
  ["atthaais", 28], ["unatis", 29], ["ikatees", 31], ["battees", 32], ["taintis", 33], ["chautees", 34], ["paintees", 35], ["chhattis", 36], ["saintees", 37], ["adtees", 38],
  ["chalees", 40], ["chaalees", 40], ["iktalees", 41], ["chauvalis", 44], ["paintalees", 45], ["chhiyalis", 46], ["unanchas", 49], ["pachaas", 50], ["ikyawan", 51], ["bawan", 52],
  ["tirepan", 53], ["chauwan", 54], ["pachapan", 55], ["chhappan", 56], ["satavan", 57], ["athavan", 58], ["chhiyasath", 66], ["sarsath", 67], ["chhihattar", 76],
  ["pachhattar", 75], ["unyasi", 79], ["assee", 80], ["atthasi", 88], ["nabbay", 90], ["baanve", 92], ["bayanve", 92], ["pachanwe", 95], ["sattaanve", 97], ["ninanve", 99], ["ninyanwe", 99]];

it("reads every number from 21 to 99", () => {
  expect(usual).toHaveLength(79);
  const wrong = usual.flatMap((word, i) => inDigits("fees " + word + " hazaar hai").text === "fees " + (i + 21) * 1000 + " hai" ? [] : [word]);
  expect(wrong).toEqual([]);
});
it("reads common other spellings", () => {
  const wrong = others.flatMap(([word, n]) => inDigits("sirf " + word + " sau rupaye").text === "sirf " + n * 100 + " rupaye" ? [] : [word]);
  expect(wrong).toEqual([]);
});
it.each([
  "The bees and the golf tees are in the shed.",
  "Mere saath aao, sab theek hai.",
  "Students do not sit near the tees or the bees.",
  "Varanasi mein Assi ghat dekhne jao.",
  "Abdul Sattar padhata hai.",
  "Bais sahab aaye the.",
  "Students ko ye do baatein yaad rakhni chahiye.",
])("does not read a number in an ordinary sentence: %s", text => {
  expect(inDigits(text).text).toBe(text);
});
