/** Rows of a raw db.execute result, whichever driver ran it (postgres.js returns the array, PGlite returns { rows }). A leaf module: no imports, so any server file may use it. */
export function rowsOf<T>(res: unknown): T[] {
  return (Array.isArray(res) ? res : ((res as { rows?: T[] }).rows ?? [])) as T[];
}
