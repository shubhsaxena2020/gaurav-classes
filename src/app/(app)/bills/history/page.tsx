import { getDb, isDemoMode } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { formatDate, formatINR } from "@/lib/money";
import { recentBills } from "@/server/store-reports";
import { Button, Input, LinkButton, PageHeader } from "@/components/ui";
import { Table, Th, Td } from "@/components/ui/table";
import Link from "@/components/ui/link";

export default async function History({ searchParams }: { searchParams: Promise<{ q?: string; page?: string }> }) {
  const scope = scopeOf(await requirePath("/bills"));
  const p = await searchParams;
  const page = Math.min(100000, Math.max(1, parseInt(p.page ?? "") || 1));
  const rows = await recentBills(await getDb(), scope, p.q, page);
  const url = (n: number) => "/bills/history?" + new URLSearchParams({ q: p.q ?? "", page: String(n) });
  return <>
    <PageHeader title="Bill history" subtitle={isDemoMode() ? "Sample bills" : undefined} actions={<LinkButton href="/bills">New bill</LinkButton>} />
    <form className="mb-4 flex gap-2"><Input name="q" defaultValue={p.q} aria-label="Find bill" placeholder="Bill, credit note, customer or phone" /><Button variant="secondary">Search</Button></form>
    <Table><thead><tr>{["Bill","Date","Customer","Total","Status"].map((s) => <Th key={s}>{s}</Th>)}</tr></thead>
      <tbody>{rows.slice(0,30).map((b) => <tr key={b.id}>
        <Td label="Bill"><Link className="font-bold text-brand" href={"/bills/" + b.id}>{b.number}</Link></Td>
        <Td label="Date">{formatDate(b.issuedOn)}</Td><Td label="Customer">{b.name}</Td><Td label="Total">{formatINR(b.total)}</Td>
        <Td label="Status">{b.credit || (b.reversedOn ? "Cancelled" : b.paid === b.total ? "Paid" : formatINR(b.total - b.paid) + " due")}</Td>
      </tr>)}</tbody>
    </Table>
    {page > 1 && <LinkButton variant="ghost" href={url(page-1)}>Previous</LinkButton>}
    {rows.length > 30 && <LinkButton variant="ghost" href={url(page+1)}>Next</LinkButton>}
  </>;
}
