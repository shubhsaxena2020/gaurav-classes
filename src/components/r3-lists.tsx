import { Pencil, Trash2 } from "lucide-react";
import { editRemarkAction, removeRemarkAction } from "@/actions/r3";
import { SimpleForm } from "@/components/r3-forms";
import { ActionForm, Button, Card, EmptyState } from "@/components/ui";
import { formatDate } from "@/lib/money";
import type { Remark } from "@/server/remarks";

/** A timeline of teacher remarks. The remove button shows only where the caller may remove (the server re-checks: the author, or a branch admin). */
export function RemarkList({ remarks, showStudent, canRemove, canEdit = false, empty }: { remarks: Remark[]; showStudent: boolean; canRemove: boolean | "own"; /** Only the author may edit (the server re-checks); pass true for a teacher looking at their own list. */ canEdit?: boolean; empty: string }) {
  if (!remarks.length) return <EmptyState title={empty} />;
  return (
    <Card className="divide-y divide-line overflow-hidden" data-testid="remark-list">
      {remarks.map((r) => (
        <article key={r.id} className="px-5 py-3" data-testid="remark">
          <p className="whitespace-pre-wrap break-words text-sm">{r.body}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
            {showStudent && <span className="font-bold text-foreground">{r.studentName}</span>}
            <span>{r.teacherName} &middot; {formatDate(r.createdAt.toISOString().slice(0, 10))}{r.editedAt && <span data-testid="remark-edited"> &middot; edited {formatDate(r.editedAt.toISOString().slice(0, 10))}</span>}</span>
            {canEdit && r.mine && (
              <details className="w-full" data-testid="remark-edit">
                <summary className="inline-flex min-h-8 cursor-pointer items-center gap-1 font-bold text-brand hover:underline"><Pencil className="size-3.5" aria-hidden /> Edit</summary>
                <div className="mt-2">
                  <SimpleForm bare action={editRemarkAction} submit="Save changes" hidden={{ id: r.id }} fields={[{ name: "body", label: "Remark", type: "textarea", required: true, max: 500, value: r.body }]} />
                </div>
              </details>
            )}
            {(canRemove === true || (canRemove === "own" && r.mine)) && (
              <ActionForm action={removeRemarkAction} success="Remark removed" confirm={{ title: "Remove this remark?", body: "It is hidden from the parent and the admins." }} className="ml-auto">
                <input type="hidden" name="id" value={r.id} />
                <Button type="submit" variant="ghost" size="sm" aria-label="Remove remark"><Trash2 className="size-3.5" aria-hidden /> Remove</Button>
              </ActionForm>
            )}
          </div>
        </article>
      ))}
    </Card>
  );
}
