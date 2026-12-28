import type { Metadata } from "next";
import { getDb } from "@/db";
import { activePreferences, preferences } from "@/server/ai/agent/preferences";
import { chatHome } from "@/actions/assistant-chats";
import { forgetPreferenceAction } from "@/actions/assistant";
import { ActionForm, Button } from "@/components/ui";
import { requirePath } from "@/lib/auth";
import { AssistantChat } from "@/components/assistant";

export const metadata: Metadata = { title: "Ask AI" };
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export default async function AssistantPage() {
  const user = await requirePath("/assistant");
  const [facts, initial] = await Promise.all([preferences(await getDb(), user.id), chatHome().catch(() => undefined)]);
  const active = new Set(activePreferences(facts));
  return <>
    {facts.length > 0 && <details className="mx-auto mb-1 max-w-[50rem] text-sm">
      <summary className="cursor-pointer py-1 font-medium text-muted">Saved preferences ({facts.length})</summary>
      <p className="mb-2 text-muted">Only you can see these. New chat keeps them. To add one, say “Remember I prefer reports as PDF”.</p>
      <ul className="max-h-48 overflow-y-auto">
        {facts.map(fact => <li key={fact} className="flex items-center justify-between gap-2 border-t border-line py-1">
          <span className="break-words">{fact}<span className="ml-2 text-xs text-muted">{active.has(fact) ? "In use" : "Saved · outside current prompt"}</span></span>
          <ActionForm action={forgetPreferenceAction} success="Preference forgotten">
            <input type="hidden" name="fact" value={fact} />
            <Button size="sm" type="submit" variant="ghost" aria-label={"Forget " + fact}>Forget</Button>
          </ActionForm>
        </li>)}
      </ul>
    </details>}
    <AssistantChat key={initial?.child ?? user.id} initial={initial} name={user.name} role={user.role} />
  </>;
}
