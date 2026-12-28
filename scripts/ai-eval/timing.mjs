import os from "node:os";

// This concerns the test runner only. Busy Windows hosts can starve a background process.
export function prioritizeRunner() {
  if (process.platform === "win32") os.setPriority(0, os.constants.priority.PRIORITY_ABOVE_NORMAL);
}

export function measureGaps() {
  let last = performance.now(), longest = 0;
  function tick() {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
  }
  const timer = setInterval(tick, 50);
  timer.unref();
  return () => {
    clearInterval(timer);
    tick();
    const gapMs = Math.ceil(longest);
    console.log("Longest event-loop gap (ms)", gapMs, gapMs > 1000 ? "INVALID TIMINGS" : "OK");
    return { gapMs, timingValid: gapMs <= 1000 };
  };
}
