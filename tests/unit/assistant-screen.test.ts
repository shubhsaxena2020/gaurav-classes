import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { watchReply, applyEvent, readTurn, requestTurn, type Reply, type TurnEvent } from "@/components/assistant-stream";
import { clientId } from "@/lib/client-id";
import { Answer } from "@/components/assistant-markdown";
import { Chart, chartPalette, darkChartPalette } from "@/components/assistant-chart";
import { reportCsv, RichResult } from "@/components/assistant-cards";

function stream(events: TurnEvent[]) {
  const bytes = new TextEncoder().encode(events.map(e => JSON.stringify(e)).join("\r\n"));
  return new ReadableStream<Uint8Array>({
    start(c) {
      const split = bytes.indexOf(0xe2) + 1;
      c.enqueue(bytes.slice(0, split));
      c.enqueue(bytes.slice(split));
      c.close();
    },
  });
}

test("split UTF-8, multiple lines per chunk and no final newline preserve replacement events and step order", async () => {
  let reply: Reply = { content: "", cards: [], steps: [], suggestions: [] };
  await readTurn(stream([
    { type: "step", step: { id: "1", label: "Read ₹", status: "running" } },
    { type: "text", text: "Fee" },
    { type: "step", step: { id: "2", label: "Check", status: "done" } },
    { type: "step", step: { id: "1", label: "Read ₹", status: "done" } },
    { type: "text", text: "Fees received" },
    { type: "card", card: { type: "result", title: "A" } },
    { type: "card", card: { type: "result", title: "B" } },
    { type: "suggestions", items: ["What is due?"] },
    { type: "done", outcome: "answer" },
  ]), e => { reply = applyEvent(reply, e); });
  expect(reply.content).toBe("Fees received");
  expect(reply.steps.map(s => [s.label, s.status])).toEqual([["Read ₹", "done"], ["Check", "done"]]);
  expect(reply.cards).toHaveLength(2);
  expect(reply.suggestions).toEqual(["What is due?"]);
});

test("activity describes the chosen control without displaying tool identifiers", () => {
  const reply: Reply = { content: "", cards: [], steps: [], suggestions: [] };
  const step = { id: "1", status: "running" as const, label: "Checking records", agent: "query_data", detail: "Called query_data" };
  expect(applyEvent(reply, { type: "step", step }, "Reading the fee records").steps)
    .toEqual([{ id: "1", status: "running", label: "Reading the fee records" }]);
  expect(applyEvent(reply, { type: "step", step: { ...step, label: "Creating the file" } }, "Making the Excel file").steps[0].label)
    .toBe("Making the Excel file");
  expect(applyEvent(reply, { type: "step", step: { ...step, label: "run_custom_tool" } }).steps[0].label)
    .toBe("Preparing your answer");
});

test("done replaces early source cards with the joined sources", () => {
  const reply: Reply = { content: "", cards: [{ type: "sources", items: [] }], steps: [], suggestions: [] };
  const items = [{ title: "First", url: "https://example.com" }, { title: "Second", url: "https://example.org" }];
  expect(applyEvent(reply, { type: "done", outcome: "answer", cards: [{ type: "sources", items }] }).cards)
    .toEqual([{ type: "sources", items }]);
});

test("a dropped connection is distinct from a completed or offline turn", async () => {
  await expect(readTurn(stream([{ type: "text", text: "So far" }]), () => {})).rejects.toThrow("Incomplete");
  const reply = applyEvent({ content: "", cards: [], steps: [], suggestions: [] }, { type: "done", outcome: "offline" });
  expect(reply.offline).toBe(true);
});

test("a stalled turn ends even if the transport never acknowledges cancellation", async () => {
  vi.useFakeTimers();
  try {
    const cancel = vi.fn(() => new Promise<void>(() => {}));
    let ping!: () => void;
    const body = new ReadableStream<Uint8Array>({ cancel, start(c) {
      ping = () => c.enqueue(new TextEncoder().encode('{"type":"ping"}\n'));
    } });
    const stopped = expect(readTurn(body, () => {})).rejects.toThrow("Incomplete answer");
    await vi.advanceTimersByTimeAsync(10_000);
    ping();
    await vi.advanceTimersByTimeAsync(44_999);
    expect(cancel).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await stopped;
    expect(cancel).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

test("reconnects once after a dropped stream, replacing the partial reply", async () => {
  const fetcher = vi.fn()
    .mockResolvedValueOnce(new Response(stream([{ type: "text", text: "Partial" }])))
    .mockResolvedValueOnce(new Response(stream([{ type: "text", text: "Complete" }, { type: "done", outcome: "answer" }])));
  vi.stubGlobal("fetch", fetcher);
  try {
    const answer = await requestTurn("hello", [], new AbortController().signal, () => {});
    expect(answer.content).toBe("Complete");
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetcher.mock.calls[0][1].body).clientId).toBeTruthy();
    expect(fetcher.mock.calls[0][1].body).toBe(fetcher.mock.calls[1][1].body);
  } finally { vi.unstubAllGlobals(); }
});

test("coalesces bursts of text without delaying corrections or painting after done", async () => {
  const events: TurnEvent[] = Array.from({ length: 100 }, (_, i) => ({ type: "text", text: "A".repeat(i + 1) }));
  events.push({ type: "text", text: "" }, { type: "text", text: "Correct" }, { type: "done", outcome: "answer" });
  vi.stubGlobal("fetch", async () => new Response(stream(events)));
  const frames: string[] = [];
  try {
    await requestTurn("hello", [], new AbortController().signal, reply => frames.push(reply.content));
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(frames).toEqual(["", "Correct"]);
  } finally { vi.unstubAllGlobals(); }
});

test("only interrupted transports need a saved-turn check, never a provider refusal", async () => {
  const fetcher = vi.fn().mockRejectedValue(new TypeError("Disconnected"));
  vi.stubGlobal("fetch", fetcher);
  const send = () => requestTurn("hello", [], new AbortController().signal, () => {});
  try {
    expect((await send()).interrupted).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
    fetcher.mockResolvedValueOnce(new Response("{}", { status: 403 }));
    expect((await send()).interrupted).toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(3);
  } finally { vi.unstubAllGlobals(); }
});

test("person reports leave summary, alerts and two tables open and count the rest", () => {
  const html = renderToStaticMarkup(createElement(RichResult, { role: "teacher", card: {
    type: "report", title: "Staff", stats: [], asOf: "2026-12-28", source: { tool: "person_report", args: {} },
    sections: [{ heading: "Summary", text: "Teacher" }, { heading: "Alerts", text: "Check classes" },
      ...["Batches", "Attendance", "Feedback"].map(heading => ({ heading, columns: ["Name"], rows: [["A"], ["B"]] }))],
  } }));
  expect(html.match(/<details/g)).toHaveLength(2);
  expect(html).toMatch(/<summary[^>]*>Export report<\/summary>/);
  expect(html.match(/<summary[^>]*>[^<]*\(\d+\)<\/summary>/g)).toHaveLength(1);
  expect(html.replace(/\s+/g, " ")).toMatch(/Summary.*Alerts.*Batches.*Attendance.*<details.*Feedback \(2\)/);
});

test("unverified captions stay plain without inventing controls or destinations", () => {
  const html = renderToStaticMarkup(createElement(Answer, { text:
    "Open doubts: 3\nMorning has 21 students.\n**View the batch attendance graph**\n[Download](sandbox:/fake.pdf)\n[Check details](https://fake.test/page)\n[Open Fees]\n<button>Join now</button>" }));
  expect(renderToStaticMarkup(createElement(Answer, { text: "[View graph](/unknown)", standalone: true }))).toContain("View graph");
  expect(html).toContain("Open doubts: 3");
  expect(html).toContain("Morning has 21 students.");
  expect(html).toContain("Check details");
  expect(html).not.toMatch(/sandbox|fake\.test|<button|href/);
});

test("keeps all five instructions and links only checked, permitted or supplied destinations", () => {
  const html = renderToStaticMarkup(createElement(Answer, { role: "super_admin",
    question: "Compare https://user.test/guide.",
    cards: [{ type: "sources", items: [
      { title: "Dates", url: "https://example.test/dates" }, { title: "Notice", url: "https://example.test/notice" },
    ] }],
    text: "Open Students.\n- Press Add student.\n- Tap Batch.\n- Click Save.\n- View the record.\n" +
      "[Students](/students) [Dates](https://example.test/dates) https://example.test/notice.\n" +
      "[Mine](https://user.test/guide) [Invented](/api/assistant/files/fake) [Other](https://user.test/guide2)\n" +
      "\x60\x60\x60\n[Example](https://example.test/dates)\n\x60\x60\x60\n\\[f(x) = [a](b)\\]",
  }));
  for (const step of ["Open Students.", "Press Add student.", "Tap Batch.", "Click Save.", "View the record."])
    expect(html).toContain(step);
  expect(html.match(/target="_blank"/g)).toHaveLength(3);
  for (const url of ["https://example.test/dates", "https://example.test/notice", "https://user.test/guide"]) {
    expect(html).toContain('href="' + url + '"');
    expect(html).toContain(url + "</a>");
  }
  expect(html).toContain('href="/students"');
  expect(html).toContain("Invented");
  expect(html).toContain("Other");
  expect(html).not.toMatch(/guide2|\/api\/assistant\/files/);
  expect(html).toContain("[Example](https://example.test/dates)");
  expect(html).toContain("f(x) = [a](b)");
  expect(renderToStaticMarkup(createElement(Answer, { role: "student", text: "[Students](/students)" }))).not.toContain("href=");
  const supplied = renderToStaticMarkup(createElement(Answer, {
    question: "Read https://example.test", text: "[Details](https://example.test/)",
  }));
  expect(supplied).toContain('href="https://example.test/"');
});

test("a failing reconnect backs off, pauses when hidden and expires even when a request hangs", async () => {
  vi.useFakeTimers();
  const doc = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", doc);
  const failure = vi.fn(), read = vi.fn().mockRejectedValue(new Error("No session"));
  try {
    const stop = watchReply(read, () => false, failure);
    await vi.advanceTimersByTimeAsync(6999);
    expect(read).toHaveBeenCalledTimes(2);
    doc.hidden = true;
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(12000);
    expect(read).toHaveBeenCalledTimes(2);
    doc.hidden = false;
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(43000);
    expect(read).toHaveBeenCalledTimes(5);
    expect(failure).toHaveBeenLastCalledWith(true);
    await vi.advanceTimersByTimeAsync(120000);
    expect(read).toHaveBeenCalledTimes(5);
    stop();
    failure.mockClear();
    watchReply(() => new Promise(() => {}), () => false, failure);
    await vi.advanceTimersByTimeAsync(62000);
    expect(failure).toHaveBeenCalledWith(true);
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

test("a two-minute lock can resume a hung read without repainting its late result", async () => {
  vi.useFakeTimers();
  const doc = Object.assign(new EventTarget(), { hidden: false });
  vi.stubGlobal("document", doc);
  const stale = Promise.withResolvers<string>();
  const read = vi.fn().mockReturnValueOnce(stale.promise).mockResolvedValue("saved");
  const receive = vi.fn(() => true), failure = vi.fn();
  try {
    const stop = watchReply(read, receive, failure);
    await vi.advanceTimersByTimeAsync(1100);
    doc.hidden = true;
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(120000);
    expect(read).toHaveBeenCalledOnce();
    expect(failure).not.toHaveBeenCalled();
    doc.hidden = false;
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(1100);
    stale.resolve("working");
    await vi.advanceTimersByTimeAsync(1000);
    expect(receive).toHaveBeenCalledExactlyOnceWith("saved");
    stop();
  } finally { vi.unstubAllGlobals(); vi.useRealTimers(); }
});

test("plain HTTP still produces distinct v4 form IDs", () => {
  vi.stubGlobal("crypto", { getRandomValues: crypto.getRandomValues.bind(crypto) });
  try {
    expect(clientId()).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
    expect(clientId()).not.toBe(clientId());
  } finally { vi.unstubAllGlobals(); }
});

test("code fences preserve whitespace and escape markup", () => {
  const html = renderToStaticMarkup(createElement(Answer, { text: "```ts\n  <script>\n  2. code\n```" }));
  expect(html).toContain('tabindex="0"');
  expect(html).toContain("<code>  &lt;script&gt;\n  2. code</code>");
});

test("display maths keeps each step and typesets units without TeX spacing commands", () => {
  const text = String.raw`Speed
\[
\begin{aligned}
v &= \frac{3}{2}\ \text{m/s} \\
s &= 5\,\mathrm{cm}
A &= 25\;\text{cm}^2
\end{aligned}
\]
$$a=1\\b=2$$`;
  const html = renderToStaticMarkup(createElement(Answer, { text }));
  expect(html).not.toMatch(/\\|&amp;=/);
  expect(html).toContain("(3) / (2) m/s");
  expect(html).toContain("5 cm");
  expect(html).toContain("25 cm<sup>2</sup>");
  expect(html).toMatch(/m\/s<\/span><\/p><p><span[^>]+>s/);
  expect(html).toMatch(/a=1<\/span><\/p><p><span[^>]+>b=2/);
});

test("answers render maths, lists and tables without interpreting HTML or URLs", () => {
  const text = "**Check**\n1. $x^2 + \\frac{1}{3}$\n2. <img src=x onerror=alert(1)>\n\n| A | B |\n| --- | --- |\n| 1 | [x](javascript:alert(1)) |";
  const html = renderToStaticMarkup(createElement(Answer, { text }));
  for (const part of ["<strong>Check</strong>", "<ol", "<sup>2</sup>", "(1) / (3)", "<table", "&lt;img"]) expect(html).toContain(part);
  expect(html).not.toMatch(/<img|href=/);
  expect(html).toContain('aria-label="Answer table"');
  expect(html).toContain('tabindex="0"');
});

test("count axes use whole ticks and distinguish students from percentages", () => {
  const plot = (unit: "count" | "percent") => renderToStaticMarkup(createElement(Chart, { chart: {
    type: "chart", title: "Class attendance", asOf: "18:00", kind: "bar", labels: ["Today"], series: [{ name: "Present", values: [21] }], unit,
  } }));
  expect(plot("count")).toContain("Count");
  expect(plot("count")).not.toContain("10.5");
  expect(plot("percent")).toContain("10.5%");
});

test("every plot colour contrasts with its chart surface", () => {
  for (const colour of [...chartPalette, ...darkChartPalette]) {
    const [r, g, b] = colour.slice(1).match(/../g)!.map(s => parseInt(s, 16) / 255)
      .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
    expect(chartPalette.includes(colour) ? 1.05 / luminance : luminance / 0.061).toBeGreaterThanOrEqual(3);
  }
});

test("report download contains chart numbers and quotes unsafe or multiline cells", () => {
  const csv = reportCsv({ type: "report", title: "Fees", asOf: "18:42", stats: [{ label: "Due", value: "₹2,000" }],
    sections: [{ heading: "Batch", columns: ["Name"], rows: [["=1+1"], ["A\nB"]],
      chart: { type: "chart", title: "Days", kind: "bar", unit: "rupees", asOf: "18:42", labels: ["Mon"], series: [{ name: "Paid", values: [150] }] } }] });
  for (const part of ['Due,"₹2,000"', "Mon,150", "'=1+1", '"A\nB"']) expect(csv).toContain(part);
});

test("modular arithmetic and compact fractions keep complete TeX commands distinct", () => {
  const text = String.raw`$5+\operatorname{lcm}(8,12)k\equiv0\pmod{7}\Rightarrow n=\boxed{77}$ and $\frac12 \pm \frac1{x}$`;
  const html = renderToStaticMarkup(createElement(Answer, { text }));
  expect(html).toContain("5+lcm(8,12)k≡0 (mod 7)⇒ n=77");
  expect(html).toContain("(1) / (2) ± (1) / (x)");
  expect(html).not.toContain("±od");
});
