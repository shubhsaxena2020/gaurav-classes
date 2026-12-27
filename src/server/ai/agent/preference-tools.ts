import { z } from "zod";
import { defineTool, registerTool } from "./tools";
import { can } from "@/lib/permissions";
import { preferenceIssue, preferenceFrom, preferences, updatePreference } from "./preferences";

registerTool(
  defineTool({
    name: "recall_preferences",
    kind: "read",
    perm: "assistant.use",
    schema: z.strictObject({}),
    description: "What do you remember about me? List this account's saved preferences. They cannot authorise changes.",
    async prepare({ db, scope }) {
      const facts = await preferences(db, scope.userId);
      return { kind: "answer", model: { preferences: facts }, summary: facts.length ? facts.join("\n") : "You have no saved preferences." };
    },
  }),
);

for (const name of ["remember", "forget"] as const) {
  const remove = name === "forget";
  registerTool(
    defineTool({
      name,
      kind: "write",
      perm: "assistant.use",
      schema: z.strictObject({}),
      description: remove
        ? "Forget a saved preference named in this message."
        : "Remember only the user's own explicit standing preference for work, formatting or a batch alias. No arguments.",
      async prepare(ctx) {
        const message = ctx.userText?.trim() ?? "";
        if (ctx.tainted || ctx.attachments?.length) return { kind: "error", message: "Please state the preference on its own in chat." };
        let fact: string | undefined;
        if (remove) {
          const key = /^(?:please )?forget (?:my |the )?(.+?)[.!]?$/i.exec(message)?.[1].toLowerCase();
          if (!key) return { kind: "error", message: "Say which preference to forget." };
          const saved = await preferences(ctx.db, ctx.scope.userId);
          const matches = saved.filter((f) => f.toLowerCase().includes(key));
          fact = saved.find((f) => f.toLowerCase() === key) ?? (matches.length === 1 ? matches[0] : undefined);
          if (!fact)
            return { kind: "clarify", question: "Which preference should I forget?", options: matches.slice(0, 5).map((f) => "Forget " + f) };
        } else {
          fact = preferenceFrom(message);
          const issue = await preferenceIssue(ctx.db, ctx.scope, fact ?? message);
          if (issue === "batch") return { kind: "clarify", question: "Which batch? Use its full name as shown on Batches.", options: [] };
          if (issue === "person") {
            const summary = "I can't save student or family details as a work preference. Use the student's Remarks for your note.";
            return can(ctx.scope.role, "remarks.view")
              ? {
                  kind: "answer",
                  model: { message: summary },
                  summary,
                  card: { type: "link", title: "Student remarks", href: "/remarks", label: "Open Remarks" },
                }
              : { kind: "error", message: "Keep student details out of saved preferences. You can ask for a progress report instead." };
          }
          if (issue) fact = undefined;
        }
        if (!fact)
          return {
            kind: "error",
            message: "I can save a standing report format, language, amount style or batch alias. Leave personal details out.",
          };
        return {
          kind: "preview",
          payload: { fact },
          preview: { title: remove ? "Forget this preference?" : "Keep this after New chat?", lines: [{ label: "Your preference", value: fact }] },
        };
      },
      async execute({ db, scope }, payload) {
        await updatePreference(db, scope, z.string().min(1).max(300).parse(payload.fact), remove);
        return { message: remove ? "Preference forgotten." : "Preference saved for your account." };
      },
    }),
  );
}
