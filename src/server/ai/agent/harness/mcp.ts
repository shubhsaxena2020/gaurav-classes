import { randomBytes } from "node:crypto";
import { z } from "zod";
import { AuthzError, UserError } from "@/lib/errors";
import { viewerContext } from "@/server/access";
import { enabledBranchIds } from "../call";
import { authRevision } from "../lifecycle";
import { checkTurn } from "../turn-state";
import { wrapToolResult } from "../memory";
import type { ToolCtx } from "../tools";
import type { Render } from "./box";

export type Capability = {
  name: string;
  description: string;
  inputSchema: object;
  call: (args: Record<string, unknown>, render: Render) => Promise<unknown>;
};
const envelope = z.object({
  token: z.string(), rpc: z.object({
    jsonrpc: z.literal("2.0"), id: z.union([z.number(), z.string()]).optional(),
    method: z.string(), params: z.object({
      protocolVersion: z.string().optional(), name: z.string().optional(),
      arguments: z.record(z.string(), z.unknown()).optional(),
    }).optional(),
  }),
});

// One stateless MCP endpoint per authenticated turn, transported through the
// VM's private command channel. No instance affinity or public route required.
export async function endpoint(ctx: ToolCtx, tools: Capability[], expires = Date.now() + 240000) {
  const { db, scope, child } = ctx;
  const revision = await authRevision(db, scope.userId);
  const token = randomBytes(32).toString("base64url");
  let calls = 0;
  async function authorize() {
    ctx.signal?.throwIfAborted();
    if (Date.now() >= expires || revision !== await authRevision(db, scope.userId)) throw new AuthzError();
    await checkTurn(db);
    const enabled = await enabledBranchIds(db, scope, "assistant");
    if (!enabled.length || !scope.branchIds.every(id => enabled.includes(id))) throw new AuthzError();
    if (child && (await viewerContext(db, { id: scope.userId, role: scope.role }, child))?.studentId !== child)
      throw new AuthzError();
  }
  async function handle(body: unknown, render: Render) {
    const request = envelope.parse(body);
    if (request.token !== "Bearer " + token) throw new AuthzError();
    await authorize();
    const { method, params, id } = request.rpc;
    if (id === undefined) return null;
    const reply = (result: unknown) => ({ jsonrpc: "2.0", id, result });
    if (method === "initialize") return reply({
      protocolVersion: params?.protocolVersion ?? "2025-03-26", capabilities: { tools: {} },
      serverInfo: { name: "school", version: "1" },
    });
    if (method === "ping") return reply({});
    if (method === "tools/list") return reply({ tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    const tool = tools.find(t => t.name === params?.name);
    if (method !== "tools/call" || !tool) return { jsonrpc: "2.0", id, error: { code: -32601, message: "Unavailable" } };
    if (++calls > 32) throw new UserError("The assistant reached the tool limit.");
    try {
      const result = await tool.call(params?.arguments ?? {}, render);
      return reply({ content: [{ type: "text", text: wrapToolResult(JSON.stringify(result).slice(0, 24000)) }] });
    } catch (e) {
      ctx.signal?.throwIfAborted();
      const text = e instanceof UserError ? e.message : e instanceof z.ZodError ? e.issues[0].message : "That action was unavailable.";
      return reply({ isError: true, content: [{ type: "text", text: wrapToolResult(text) }] });
    }
  }
  return { token, handle, authorize };
}
