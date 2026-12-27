import type { DB } from "@/db";

/** The calendar lazily inserts future lessons and closure exceptions. A report
 * needs the projected dates, never persistent changes or generated IDs. */
export async function calendarPreview<T>(db: DB, read: (db: DB) => Promise<T>): Promise<T> {
  let result!: T;
  const finished = new Error("Calendar preview complete");
  try {
    await db.transaction(async tx => {
      result = await read(tx as unknown as DB);
      throw finished;
    });
  } catch (error) {
    if (error !== finished) throw error;
  }
  return result;
}
