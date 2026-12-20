/**
 * Closed public vocabulary for outbound research queries (H4-01). A query token is accepted only if it is in this list, is a
 * number in a public position (class, chapter, year...), or is an explicitly staff-approved topic token supplied by the server
 * (for example from the centre's own syllabus table). Anything else, including every lower-case name, is refused.
 * Plain words only: no person names other than eponyms that name public laws and theorems.
 */
const w = (s: string): string[] => s.split(/\s+/).filter(Boolean);

export const BOARDS_EXAMS = w("cbse icse isc ncert ncf nios cisce jee neet cuet nda ssc upsc ctet ugc net iit nit aiims sat gre ielts pyq mcq board boards nta mains advanced olympiad ntse kvpy state up mp rajasthan bihar maharashtra main");
export const STRUCTURE = w("class grade std standard chapter chapters unit units term terms paper papers sample syllabus syllabi curriculum marking scheme blueprint pattern previous year years question questions solution solutions exam exams examination internal assessment practical theory annual half yearly pre mock revision notes exercise exercises topic topics weightage weighatge marks mark design format latest new old current official reduced deleted rationalised rationalized");
export const SUBJECTS = w("maths mathematics math physics chemistry biology science english hindi sanskrit history geography civics economics political social studies accountancy accounts business commerce computer informatics evs environmental general knowledge literature grammar writing reading comprehension poetry prose");
export const MATH = w("algebra geometry trigonometry arithmetic mensuration statistics probability calculus coordinate number numbers real rational irrational polynomial polynomials quadratic equation equations linear pair variables roots discriminant factorisation factorization formula progression arithmetic geometric sequence series triangle triangles similar congruent circle circles tangent tangents secant chord area areas surface volume sphere cone cylinder frustum height distance angle angles elevation depression identities ratio ratios mean median mode frequency distribution cumulative ogive set sets relation relations function functions matrix matrices determinant determinants derivative derivatives integral integrals limit limits continuity differential vector vectors three dimensional plane line lines slope conic parabola ellipse hyperbola permutation permutations combination combinations binomial theorem complex inequalities");
export const SCIENCE = w("motion force forces laws gravitation work energy power sound light reflection refraction lens lenses mirror mirrors electricity current electric circuit resistance magnetic magnetism electromagnetic induction heat thermodynamics waves oscillations optics atom atoms atomic molecule molecules structure periodic table elements metals nonmetals carbon compounds acids bases salts reactions chemical equations solutions organic inorganic bonding thermochemistry equilibrium kinetics electrochemistry cell cells tissues photosynthesis respiration digestion circulation nervous system hormones reproduction heredity evolution genetics ecosystem ecology environment natural resources diversity living organisms plants animals human body disease microorganisms nutrition");
export const SOCIAL = w("mughal empire revolution nationalism democracy federalism constitution rights parliament election elections resources agriculture industries industry minerals water climate soil forests development sectors money credit globalisation consumer trade market demand supply national income inflation planning banking partnership accounts ledger journal depreciation cash flow company shares financial statements management marketing");
export const LANGUAGE = w("noun verb adjective adverb tense tenses voice narration speech letter essay story poem grammar unseen passage translation");
export const EPONYMS = w("pythagoras pythagorean newton newtons ohm ohms boyle boyles charles avogadro mendel euclid euclids archimedes kepler faraday lenz coulomb ampere bernoulli pascal hooke gauss fleming snell huygens bohr rutherford dalton mendeleev darwin lamarck heron herons thales cartesian indian india");
export const FUNCTION_WORDS = w("a an the of in on for to and or with from by at as is are what which how why when about vs versus with without to into i ii iii iv v vi vii viii ix x xi xii");

export const PUBLIC_VOCABULARY: ReadonlySet<string> = new Set([...BOARDS_EXAMS, ...STRUCTURE, ...SUBJECTS, ...MATH, ...SCIENCE, ...SOCIAL, ...LANGUAGE, ...EPONYMS, ...FUNCTION_WORDS]);

/** Words after which a small number is a public position (class 10, chapter 4). */
export const NUMBER_CONTEXT: ReadonlySet<string> = new Set(w("class grade std standard chapter chapters unit units term paper exercise ex section set question q part"));
const YEAR = /^(20[12]\d)(-(\d{2}|20[12]\d))?$/;
const SMALL = /^\d{1,2}(\.\d{1,2})?$/;

export type VocabResult = { ok: true } | { ok: false; token: string; reason: string };

/** Token-by-token allowlist check over an already-normalised query. */
export function checkVocabulary(query: string, approved: ReadonlySet<string> = new Set()): VocabResult {
  const toks = query.toLowerCase().match(/[a-z0-9]+(?:[.\-][a-z0-9]+)*/g) ?? [];
  if (!toks.length) return { ok: false, token: "", reason: "empty" };
  let prev = "";
  for (const t of toks) {
    if (PUBLIC_VOCABULARY.has(t) || approved.has(t)) {
      prev = t;
      continue;
    }
    if (YEAR.test(t)) {
      prev = t;
      continue;
    }
    if (SMALL.test(t) && NUMBER_CONTEXT.has(prev)) {
      prev = t;
      continue;
    }
    return { ok: false, token: t, reason: /^\d/.test(t) ? "number outside a public position (class, chapter, unit, year)" : "word is not in the approved public vocabulary" };
  }
  return { ok: true };
}
