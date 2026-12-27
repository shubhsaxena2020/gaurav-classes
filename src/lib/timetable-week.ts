import { addDays } from "./money";

type Lesson = { date: string; startMin: number; endMin: number };

/** Anchor each column to its first real slot, so a string of small changes cannot drift into the next period. */
export function groupWeek<T extends Lesson>(monday: string, rows: T[]) {
  const periods: (Omit<Lesson, "date"> & { lessons: T[] })[] = [];
  const slots = new Map<string, T[]>();
  for (const row of rows) {
    const key = row.startMin + "-" + row.endMin;
    if (!slots.has(key)) slots.set(key, []);
    slots.get(key)!.push(row);
  }
  for (const lessons of [...slots.values()].sort(([a], [b]) => a.startMin - b.startMin || a.endMin - b.endMin)) {
    const { startMin, endMin } = lessons[0];
    const dates = new Set(lessons.map(l => l.date));
    const match = periods.find(p =>
      startMin < p.endMin && startMin - p.startMin <= 10 && Math.abs(endMin - p.endMin) <= 10 &&
      !p.lessons.some(l => dates.has(l.date))
    );
    if (match) match.lessons.push(...lessons);
    else periods.push({ startMin, endMin, lessons });
  }
  const sunday = addDays(monday, 6);
  const days = Array.from({ length: rows.some(r => r.date === sunday) ? 7 : 6 }, (_, i) => addDays(monday, i));
  return { periods, days };
}

export function ordinal(n: number) {
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[n % 10] ?? "th");
  return n + suffix;
}
