import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import type { Box } from "../../src/server/ai/agent/harness/box";

const exec = promisify(execFile);

// Test-only transport. No host mounts, forwarded ports or inherited environment.
export const docker: Box = async (job, handle, signal) => {
  const name = "gc-" + randomUUID();
  const child = spawn("docker", ["run", "-i", "--rm", "--name", name, "--network", "none",
    "--cpus", "2", "--memory", "1g", "--pids-limit", "128", "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges", "gc-harness:local", "python", "-u", "-c",
    "import sys,json; open('job.json','w').write(input()); exec(json.loads(input()))"], { signal });
  const end = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  void end.catch(() => {});
  child.stderr.pipe(process.stderr, { end: false });
  child.stdin.on("error", () => { /* The exit status is checked below. */ });
  child.stdin.write(JSON.stringify(job) + "\n" + JSON.stringify(job.worker) + "\n");
  const write = (file: string, value: unknown) => new Promise<void>((resolve, reject) => {
    const proc = spawn("docker", ["exec", "-i", name, "python", "-c",
      "import sys; open(sys.argv[1],'wb').write(sys.stdin.buffer.read())", file], { signal });
    proc.once("error", reject);
    proc.once("close", code => code ? reject(Error("Box write failed")) : resolve());
    proc.stdin.end(JSON.stringify(value));
  });
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      const event = JSON.parse(line);
      if (event.kind === "done") return event.body;
      const response = await handle(event, async input => {
        await write("input.json", input);
        const { stdout } = await exec("docker", ["exec", name, "python", "-c",
          "import json; exec(json.load(open('job.json'))['renderer'])"], { signal, maxBuffer: 5_000_000 });
        return JSON.parse(stdout);
      });
      child.stdin.write(JSON.stringify(response) + "\n");
    }
    throw Error("Box stopped " + await end);
  } finally {
    await exec("docker", ["rm", "-f", name]).catch(() => {});
  }
};
