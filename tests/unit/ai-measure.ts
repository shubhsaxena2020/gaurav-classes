import os from "node:os";

// Only opt-in evaluation scripts raise priority. Always account for a stall at the end.
export function measureGaps() {
  const priority = os.getPriority();
  if (process.platform === "win32") os.setPriority(0, os.constants.priority.PRIORITY_ABOVE_NORMAL);
  let last = performance.now(), longest = 0;
  function tick() {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
    return { longestGapMs: Math.ceil(longest), validTiming: longest <= 1000 };
  }
  const timer = setInterval(tick, 50);
  return { tick, stop() {
    clearInterval(timer);
    if (process.platform === "win32") os.setPriority(0, priority);
    return tick();
  }};
}
