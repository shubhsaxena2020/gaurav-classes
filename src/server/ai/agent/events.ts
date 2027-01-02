/**
 * The contract between the agent (server) and the chat screen (client). Both sides import these types.
 * POST /api/assistant/turn   body { text, attachments?: string[] }   answers application/x-ndjson, one AgentEvent per line.
 * POST /api/assistant/refresh body { source: CardSource }             answers { card: ChartCard | ReportCard } with current numbers (same permissions as the turn).
 * POST /api/assistant/files   multipart "file"                        answers { id, name, size, kind } or { error }.
 */
export type StepStatus = "running" | "done" | "failed";
/** One visible piece of work, in plain words: "Reading fee dues for SSC Morning". The same id is sent again when its status changes. */
export type AgentStep = { id: string; label: string; status: StepStatus; detail?: string; /** which helper did it, e.g. "Paper setter" */ agent?: string };

/** Which read produced a card, so the screen can ask for fresh numbers. Only read tools are allowed here. */
export type CardSource = { tool: string; args: Record<string, unknown> };
export type ChartCard = {
  type: "chart";
  title: string;
  kind: "bar" | "line" | "donut" | "stacked";
  unit: "rupees" | "percent" | "count";
  labels: string[];
  series: { name: string; values: number[] }[];
  /** One sentence with the main point of the chart. */
  note?: string;
  source?: CardSource;
  asOf: string;
};
export type ReportCard = {
  type: "report";
  title: string;
  subtitle?: string;
  asOf: string;
  stats: { label: string; value: string; tone?: "good" | "warn" | "bad" }[];
  sections: { heading: string; text?: string; chart?: ChartCard; columns?: string[]; rows?: string[][] }[];
  source?: CardSource;
};
/** A finished draft paper, shown question by question in the chat. Answers are only sent to staff. */
export type PaperCard = {
  type: "paper";
  title: string;
  testId: string;
  href: string;
  minutes: number;
  marks: number;
  questions: { n: number; body: string; options: string[]; answer?: string; solution?: string; topic?: string; level?: string; flagged?: string }[];
};
export type LinkCard = { type: "link"; title: string; text?: string; href: string; label: string };
/** A finished file. The link checks the permission again on every download. */
export type FileCard = { type: "file"; title: string; name: string; format: "pdf" | "xlsx" | "docx" | "pptx" | "csv"; bytes: number; href: string; /** pages, slides or sheets */ parts?: number; previewHref?: string; /** exam questions or list items in it */ questions?: number };
/** Web pages an answer rests on. */
export type SourcesCard = { type: "sources"; items: { title: string; url: string; quote?: string }[] };
export type RichCard = { type: "project"; id: string } | ChartCard | ReportCard | PaperCard | LinkCard | (FileCard & { answerKey?: FileCard }) | SourcesCard;

/** A long order and where it stands. */
export type JobView = { id: string; status: "running" | "waiting" | "stopped" | "done" | "limit"; /** carry on without being asked */ auto: boolean; runs: number; parts: { part: string; done: boolean; detail?: string }[]; note?: string };

export type AgentEvent<C = unknown> =
  | { type: "job"; job: JobView }
  | { type: "ping" }
  | { type: "step"; step: AgentStep }
  | { type: "card"; card: C }
  /** The answer so far (replace, do not append). */
  | { type: "text"; text: string }
  | { type: "suggestions"; items: string[] }
  | { type: "done"; outcome: string; cards?: C[]; offline?: boolean }
  | { type: "error"; message: string };
