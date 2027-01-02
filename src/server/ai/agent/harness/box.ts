import { readFile } from "node:fs/promises";
import { UserError } from "@/lib/errors";

export type Render = (spec: unknown) => Promise<unknown>;
type Job = { prompt: string; token: string; worker: string; renderer: string };
type Handler = (event: { kind: "mcp" | "model"; body: unknown }, render: Render) => Promise<unknown>;
export type Box = (job: Job, handle: Handler, signal: AbortSignal) => Promise<string>;

export async function job(prompt: string, token: string): Promise<Job> {
  const root = process.cwd() + "/src/server/ai/agent/harness/";
  return { prompt, token, worker: await readFile(root + "worker.py", "utf8"), renderer: await readFile(root + "render.py", "utf8") };
}

// The job channel replaces a public callback URL. No bearer token in a URL,
// open port, reusable VM, database connection or provider credential in the VM.
export const vercelBox: Box = async (job, handle, signal) => {
  const snapshotId = process.env.AI_HARNESS_SNAPSHOT;
  if (!snapshotId) throw new UserError("The assistant sandbox has not been configured.");
  const { Sandbox } = await import("@vercel/sandbox");
  const box = await Sandbox.create({ source: { type: "snapshot", snapshotId }, networkPolicy: "deny-all",
    persistent: false, timeout: 250000, resources: { vcpus: 2 }, signal });
  try {
    const write = (path: string, value: unknown) => box.writeFiles([{ path, content: Buffer.from(JSON.stringify(value)) }], { signal });
    await box.writeFiles([
      { path: "job.json", content: Buffer.from(JSON.stringify({ token: job.token, prompt: job.prompt })) },
      { path: "worker.py", content: Buffer.from(job.worker) },
      { path: "render.py", content: Buffer.from(job.renderer) },
    ], { signal });
    const cmd = await box.runCommand({ cmd: "python3", args: ["-u", "worker.py"], detached: true, signal });
    const render: Render = async input => {
      await write("input.json", input);
      const result = await box.runCommand({ cmd: "python3", args: ["render.py"], signal, timeoutMs: 20000 });
      if (result.exitCode) throw new UserError("File inspection failed. Try fewer rows or shorter sections.");
      return JSON.parse(await result.stdout());
    };
    let buffer = "";
    for await (const log of cmd.logs({ signal })) {
      if (log.stream !== "stdout") continue;
      buffer += log.data;
      if (buffer.length > 3000000) throw new UserError("This request is too large.");
      const lines = buffer.split("\n");
      buffer = lines.pop()!;
      for (const line of lines) {
        const event = JSON.parse(line);
        if (event.kind === "done" && typeof event.body === "string") return event.body;
        if (!/^[a-f0-9]{32}$/.test(event.seq)) throw new Error("Invalid job message");
        await write(event.seq + ".json", await handle(event, render));
      }
    }
    throw new UserError("The assistant sandbox stopped before it could answer.");
  } finally {
    await box.stop();
  }
};
