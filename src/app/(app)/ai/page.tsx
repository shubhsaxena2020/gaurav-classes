import type { Metadata } from "next";
import { Bot, Sparkles } from "lucide-react";
import { getDb } from "@/db";
import { setAiSwitchAction } from "@/actions/comms";
import { requirePath, scopeOf } from "@/lib/auth";
import { formatDateTime } from "@/lib/format";
import { providerFromEnv } from "@/server/ai/provider";
import { AI_FEATURES, listSwitches, recentCalls } from "@/server/ai/service";
import { ActionForm, Badge, Button, Card, EmptyState, PageHeader } from "@/components/ui";

export const metadata: Metadata = { title: "AI settings" };
export const dynamic = "force-dynamic";

export default async function AiSettingsPage() {
  const user = await requirePath("/ai");
  const scope = scopeOf(user);
  const db = await getDb();
  const [switches, calls] = await Promise.all([listSwitches(db, scope), recentCalls(db, scope, 12)]);
  const provider = providerFromEnv();
  return (
    <>
      <PageHeader title="AI settings" subtitle="AI only drafts. A person reads, edits and sends or approves everything. Each helper can be switched off per branch." />
      <Card className="mb-6 flex flex-wrap items-center gap-3 p-4" data-testid="ai-provider">
        <span className="grid size-10 place-items-center rounded-xl bg-brand-tint text-brand">
          <Bot className="size-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1 basis-64">
          <p className="font-bold">
            {provider.name === "demo" ? "Demo writer (no AI key connected)" : provider.name === "misconfigured" ? "AI is not configured correctly" : `Connected model: ${provider.model}`}
          </p>
          <p className="text-xs text-muted">
            {provider.name === "demo"
              ? "Drafts come from a built-in writer so you can try the screens. To use a real model, set AI_BASE_URL, AI_API_KEY and AI_MODEL on the server."
              : provider.name === "misconfigured"
                ? "AI_BASE_URL, AI_API_KEY and AI_MODEL must all be set. Until then AI requests fail with a clear message."
                : "Any OpenAI-compatible service. The key lives only in the server's environment."}
          </p>
        </div>
        <Badge tone={provider.name === "openai-compatible" ? "ok" : provider.name === "demo" ? "brand" : "bad"}>{provider.name}</Badge>
      </Card>

      {!switches.length ? (
        <EmptyState title="No branches" body="Add a branch first." />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2" data-testid="ai-switches">
          {switches.map((b) => (
            <Card key={b.branchId} className="p-5">
              <h2 className="mb-3 text-base font-bold">{b.branchName}</h2>
              <ul className="divide-y divide-line">
                {AI_FEATURES.map((f) => {
                  const on = b.features[f.key];
                  return (
                    <li key={f.key} className="flex flex-wrap items-center gap-3 py-3">
                      <div className="min-w-0 flex-1 basis-56">
                        <p className="flex items-center gap-1.5 text-sm font-semibold">
                          <Sparkles className="size-4 text-brand" aria-hidden /> {f.label}
                        </p>
                        <p className="text-xs text-muted">{f.help}</p>
                      </div>
                      <Badge tone={on ? "ok" : "neutral"}>{on ? "On" : "Off"}</Badge>
                      <ActionForm action={setAiSwitchAction} success="AI setting saved">
                        <input type="hidden" name="branchId" value={b.branchId} />
                        <input type="hidden" name="feature" value={f.key} />
                        <input type="hidden" name="enabled" value={on ? "0" : "1"} />
                        <Button type="submit" size="sm" variant={on ? "secondary" : "primary"} aria-label={`${on ? "Switch off" : "Switch on"} ${f.label} for ${b.branchName}`}>
                          {on ? "Switch off" : "Switch on"}
                        </Button>
                      </ActionForm>
                    </li>
                  );
                })}
              </ul>
            </Card>
          ))}
        </div>
      )}

      <h2 className="mb-2 mt-8 text-base font-bold">Recent AI requests</h2>
      {!calls.length ? (
        <p className="rounded-2xl border border-dashed border-line bg-surface px-4 py-5 text-sm text-muted">No AI requests yet. The log keeps the pseudonymised text that was sent; it never holds names or phone numbers.</p>
      ) : (
        <Card className="overflow-x-auto" data-testid="ai-calls">
          <table className="w-full min-w-[36rem] text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs font-bold uppercase tracking-wide text-muted">
                <th className="px-4 py-2.5">When</th>
                <th className="px-4 py-2.5">Branch</th>
                <th className="px-4 py-2.5">Helper</th>
                <th className="px-4 py-2.5">Provider</th>
                <th className="px-4 py-2.5">Result</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {calls.map((c) => (
                <tr key={c.id}>
                  <td className="tabular px-4 py-2 text-xs">{formatDateTime(c.createdAt)}</td>
                  <td className="px-4 py-2">{c.branchName}</td>
                  <td className="px-4 py-2">{AI_FEATURES.find((f) => f.key === c.feature)?.label ?? c.feature}</td>
                  <td className="px-4 py-2 text-xs text-muted">{c.provider}</td>
                  <td className="px-4 py-2">
                    <Badge tone={c.status === "ok" ? "ok" : c.status === "error" ? "bad" : "warn"}>{c.status}</Badge>
                    {c.error && <span className="ml-2 text-xs text-muted">{c.error}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </>
  );
}
