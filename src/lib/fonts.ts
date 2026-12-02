/**
 * Student and parent screens use the phone's own fonts instead of a web font. Loading and swapping a web font made the
 * first paint measurably slower on low-end phones (it dominated Lighthouse's main-thread time), and it saves a download
 * on mobile data. Devanagari uses Noto Sans Devanagari on Android, Nirmala UI on Windows and Devanagari Sangam MN on iOS.
 */
export const PHONE_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans Devanagari", "Nirmala UI", "Devanagari Sangam MN", sans-serif';
