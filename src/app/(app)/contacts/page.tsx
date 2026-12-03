import type { Metadata } from "next";
import { Clock, Mail, MapPin, MessageCircle, Phone, Trash2 } from "lucide-react";
import { addKeyContactAction, removeKeyContactAction, saveContactAction } from "@/actions/r3";
import { ChildSwitcher } from "@/components/child-switcher";
import { SimpleForm } from "@/components/r3-forms";
import { ActionForm, Button, Card, EmptyState, PageHeader } from "@/components/ui";
import { requireViewer } from "@/lib/viewer";
import { familyContacts, staffContacts, type ContactCard } from "@/server/contacts";

export const metadata: Metadata = { title: "Contacts" };
export const dynamic = "force-dynamic";

const tel = (p: string) => `tel:+91${p}`;
const wa = (p: string) => `https://wa.me/91${p}`;

function Line({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <li className="flex items-start gap-2.5 text-sm">
      <span className="mt-0.5 text-muted" aria-hidden>{icon}</span>
      <span className="min-w-0 break-words">{children}</span>
    </li>
  );
}

function CardView({ c, edit }: { c: ContactCard; edit: boolean }) {
  const phone = c.officePhone || c.branchPhone;
  return (
    <Card className="p-5" data-testid="contact-card">
      <h2 className="text-lg font-extrabold">{c.branchName}</h2>
      {c.address && <p className="mt-0.5 text-sm text-muted">{c.address}</p>}
      <ul className="mt-3 space-y-2">
        {phone && <Line icon={<Phone className="size-4" />}><a className="font-semibold text-brand hover:underline" href={tel(phone)}>{phone}</a> <span className="text-muted">office</span></Line>}
        {c.whatsapp && <Line icon={<MessageCircle className="size-4" />}><a className="font-semibold text-ok hover:underline" href={wa(c.whatsapp)} target="_blank" rel="noopener noreferrer">WhatsApp {c.whatsapp}</a></Line>}
        {c.email && <Line icon={<Mail className="size-4" />}><a className="font-semibold text-brand hover:underline" href={`mailto:${c.email}`}>{c.email}</a></Line>}
        {c.timings && <Line icon={<Clock className="size-4" />}>{c.timings}</Line>}
        {c.mapUrl && <Line icon={<MapPin className="size-4" />}><a className="font-semibold text-brand hover:underline" href={c.mapUrl} target="_blank" rel="noopener noreferrer">Open the map</a></Line>}
      </ul>
      {c.people.length > 0 && (
        <div className="mt-4">
          <h3 className="mb-1.5 text-xs font-bold uppercase tracking-wide text-muted">Who to call</h3>
          <ul className="divide-y divide-line rounded-xl border border-line">
            {c.people.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm" data-testid="key-contact">
                <span className="min-w-0 flex-1 basis-40"><b>{p.role}</b> · {p.name}</span>
                {p.phone && <a className="inline-flex min-h-9 items-center font-semibold text-brand hover:underline" href={tel(p.phone)}>{p.phone}</a>}
                {p.phone && <a className="inline-flex min-h-9 items-center font-semibold text-ok hover:underline" href={wa(p.phone)} target="_blank" rel="noopener noreferrer">WhatsApp</a>}
                {edit && (
                  <ActionForm action={removeKeyContactAction} success="Contact removed" confirm={{ title: `Remove ${p.name}?`, body: "They will no longer appear on the contact card." }}>
                    <input type="hidden" name="id" value={p.id} />
                    <Button type="submit" variant="ghost" size="sm" aria-label={`Remove ${p.name}`}><Trash2 className="size-3.5" aria-hidden /></Button>
                  </ActionForm>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {edit && (
        <details className="mt-4 rounded-xl border border-line p-3" data-testid="contact-edit">
          <summary className="cursor-pointer text-sm font-bold text-brand">Edit contact details</summary>
          <div className="mt-3">
            <SimpleForm
              bare
              action={saveContactAction}
              submit="Save contact details"
              hidden={{ branchId: c.branchId }}
              fields={[
                { name: "officePhone", label: "Office phone", type: "tel", value: c.officePhone, max: 20 },
                { name: "whatsapp", label: "WhatsApp number", type: "tel", value: c.whatsapp, max: 20 },
                { name: "email", label: "E-mail", type: "email", value: c.email, max: 120 },
                { name: "timings", label: "Opening hours", value: c.timings, max: 200, placeholder: "Mon to Sat, 9 am to 7 pm" },
                { name: "mapUrl", label: "Map link (https://)", type: "url", value: c.mapUrl, max: 400, wide: true },
              ]}
            />
          </div>
          <h3 className="mb-2 mt-5 text-sm font-bold">Add a person to the card</h3>
          <SimpleForm bare action={addKeyContactAction} submit="Add person" hidden={{ branchId: c.branchId }} fields={[{ name: "role", label: "Role", required: true, max: 40, placeholder: "Front desk" }, { name: "name", label: "Name", required: true, max: 80 }, { name: "phone", label: "Mobile (optional)", type: "tel", max: 20 }]} />
        </details>
      )}
    </Card>
  );
}

/** Who to call: office phone, WhatsApp, e-mail, opening hours, map and key people per branch. Admins edit; everyone else reads (a student or parent sees their own branch). */
export default async function ContactsPage() {
  const { user, db, family, scope } = await requireViewer("/contacts");
  const cards = family ? (family.ctx ? await familyContacts(db, family.ctx.branchId) : []) : await staffContacts(db, scope!);
  const edit = user.role === "super_admin" || user.role === "branch_admin";
  return (
    <>
      {family && <ChildSwitcher kids={family.kids} selectedId={family.ctx?.studentId ?? null} label="Child" />}
      <PageHeader title="Contacts" subtitle={family ? "Call or message the centre. One tap." : "The helpline card each branch shows to students and parents."} />
      {!cards.length ? (
        <EmptyState title="No contact details yet" body={edit ? "Open a branch and add the office phone." : "The office has not added contact details yet."} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {cards.map((c) => (
            <CardView key={c.branchId} c={c} edit={edit} />
          ))}
        </div>
      )}
    </>
  );
}
