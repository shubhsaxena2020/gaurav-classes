import type { exams } from "./centre";

export type Exam = typeof exams[number];

type Guide = {
  target: string;
  qualification: string;
  subjects: string;
  format: string;
  eligibility: string;
  pattern: string;
  practice: string;
  authority: string;
};

// Each entry describes one recruitment notice, not every post in the group.
// The corresponding course page carries the source PDF.
export const guides: Record<Exam, Guide> = {
  SSC: {
    target: "CGL · Central government posts",
    qualification: "Graduate",
    subjects: "Maths, reasoning, English and general awareness",
    format: "Two computer-based tiers",
    eligibility: "Most posts need a recognised bachelor’s degree or equivalent. Check the extra subject requirements for statistics posts.",
    pattern: "CGL 2026 has two computer-based tiers. Tier I has 25 multiple-choice questions in each of four sections. Check the Tier II papers for your post.",
    practice: "Start with fractions and percentages. Use a timed set to find where you slow down, then bring one difficult calculation to class and compare methods.",
    authority: "https://ssc.gov.in/",
  },
  Bank: {
    target: "IBPS · Probationary Officers",
    qualification: "Graduate in any subject",
    subjects: "English, reasoning and quantitative aptitude",
    format: "Prelims, mains and interview process",
    eligibility: "PO/MT XV accepts a degree in any discipline from a recognised university or an equivalent qualification recognised by the central government.",
    pattern: "The online prelims have 100 questions across three separately timed sections. After the main exam, shortlisted candidates take a personality test and attend an interview.",
    practice: "Time a short set of interest calculations. Check whether you used the annual rate or the monthly rate, then try the same problem with a different term.",
    authority: "https://www.ibps.in/",
  },
  Police: {
    target: "UP Police · Sub-Inspectors",
    qualification: "Graduate or equivalent",
    subjects: "Hindi, law, general knowledge, maths and reasoning",
    format: "Written paper and physical tests",
    eligibility: "The 2025 UP Police SI notice requires a degree from a university established by law in India or a government-recognised equivalent. Check physical standards separately.",
    pattern: "The written paper has four sections of 40 questions each, worth 400 marks in total. Shortlisted candidates face document checks, physical standards and a physical efficiency test.",
    practice: "Mark north before drawing a route. Work through turns one at a time, then test yourself with a similar route facing a different direction.",
    authority: "https://uppbpb.gov.in/",
  },
  Railway: {
    target: "RRB NTPC · Undergraduate posts",
    qualification: "Class 12 or equivalent",
    subjects: "Maths, reasoning and general awareness",
    format: "Two computer-based tests",
    eligibility: "CEN 07/2025 specifies Class 12 or equivalent, generally with 50% overall. See Annexure A for exceptions, including candidates with higher qualifications.",
    pattern: "The first computer-based test has 100 questions. A second test follows. Some clerical posts require typing before document verification and medical examination.",
    practice: "Sketch the train at the start and finish. Mark the distance its nose travels, convert speed to metres per second, then check your answer against the diagram.",
    authority: "https://www.rrbcdg.gov.in/",
  },
  UPSSSC: {
    target: "PET · Uttar Pradesh Group C posts",
    qualification: "Class 10 or equivalent for PET",
    subjects: "Languages, reasoning, general studies and data interpretation",
    format: "PET followed by a post-specific stage",
    eligibility: "PET 2025 requires a high school pass (Class 10) or equivalent. Each Group C post has its own qualifications. Check them before applying for the main exam.",
    pattern: "PET 2025 has 100 multiple-choice questions in two hours. Each wrong answer costs a quarter mark. The commission uses PET scores to shortlist applicants for post-specific main exams.",
    practice: "Use the register below to practise comparing two rows. Divide completed work by total work for each row before comparing percentages.",
    authority: "https://upsssc.gov.in/AllNotifications.aspx",
  },
  Airforce: {
    target: "Indian Air Force · Agniveervayu",
    qualification: "Class 12 or eligible alternative",
    subjects: "English with science or reasoning and general awareness",
    format: "Online test, fitness and medical checks",
    eligibility: "For intake 01/2027, the Class 12 route needs at least 50% overall and 50% in English. Science applicants need maths, physics and English. The notice also lists diploma and vocational routes.",
    pattern: "The online test lasts 60 minutes for science, 45 for other subjects or 85 for both. Later phases include fitness and adaptability tests and a medical examination.",
    practice: "For science, draw the forces before doing the maths. For reasoning, write down the rule behind a sequence and test it on the next term.",
    authority: "https://iafrecruitment.edcil.co.in/",
  },
  TGT: {
    target: "KVS and NVS · Maths teachers",
    qualification: "Relevant degree and teaching qualification",
    subjects: "Reasoning, languages, numeracy and subject knowledge",
    format: "Two tiers and an interview",
    eligibility: "For TGT Maths in recruitment 01/2025, check the required combination of maths, physics and another listed subject, the teacher training route and CTET Paper II.",
    pattern: "The first tier is an objective screening test. The second tests subject knowledge with objective and written questions. Shortlisted candidates attend an interview.",
    practice: "Solve an equation, then explain each line to a learner. Use the board below to spot a common error and work out how to correct it.",
    authority: "https://www.cbse.gov.in/cbsenew/recruitment.html",
  },
  NDA: {
    target: "National Defence Academy cadets",
    qualification: "Class 12, subjects depend on wing",
    subjects: "Mathematics, English and general knowledge",
    format: "Two written papers and SSB",
    eligibility: "NDA (I) 2026 requires Class 12 or equivalent for the Army wing. The Air Force and Naval wings require physics, chemistry and mathematics at that level.",
    pattern: "The objective written papers are Mathematics (300 marks) and General Ability (600 marks). Written qualifiers go on to Services Selection Board tests and interview.",
    practice: "Sketch a right triangle from the field problem below. Label the opposite and adjacent sides before choosing a ratio. Then change the height and solve again.",
    authority: "https://www.upsc.gov.in/active-examinations/",
  },
};
