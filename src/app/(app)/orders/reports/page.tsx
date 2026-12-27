import Link from "@/components/ui/link";
import { getDb, isDemoMode } from "@/db";
import { requirePath, scopeOf } from "@/lib/auth";
import { formatINR } from "@/lib/money";
import { UserError } from "@/lib/errors";
import { reportNames, storeReport } from "@/server/store-reports";
import { Button, EmptyState, Field, Input, LinkButton, PageHeader } from "@/components/ui";
import { Table, Td, Th } from "@/components/ui/table";

export default async function Reports({ searchParams }: { searchParams: Promise<Record<string,string>> }) {
  const scope = scopeOf(await requirePath("/orders"));
  const p = await searchParams;
  let report;
  try { report = await storeReport(await getDb(), scope, p); }
  catch (e) {
    if (e instanceof UserError) return <EmptyState title={e.message} action={<LinkButton href="/orders/reports">Reset dates</LinkButton>} />;
    throw e;
  }
  const { kind, from, to, headers, rows, links } = report;
  const page = Math.max(1, parseInt(p.page) || 1);
  const query = new URLSearchParams({ kind, from, to });
  return <>
    <PageHeader title="Sales reports" subtitle={(isDemoMode() ? "Sample · " : "") + (kind === "low" ? "Active products with five or fewer units." : kind === "unpaid" ? "Current balances across all dates." : kind === "product" ? "Store items only, before bill round-off. Returns reduce sales on the reversal date." : "All billed lines, including fees. Reversals appear on the day recorded.")} actions={<LinkButton href={"/orders/reports/export?" + query} prefetch={false}>Download CSV</LinkButton>} />
    <div className="mb-4 flex flex-wrap gap-2">{Object.entries(reportNames).map(([k,label]) => <LinkButton key={k} variant={kind === k ? "primary" : "secondary"} href={"/orders/reports?" + new URLSearchParams({ kind:k,from,to })}>{label}</LinkButton>)}</div>
    {(kind === "day" || kind === "product") && <form className="mb-4 flex flex-wrap items-end gap-2">
      <input type="hidden" name="kind" value={kind} /><Field label="From"><Input type="date" name="from" defaultValue={from} /></Field>
      <Field label="To"><Input type="date" name="to" defaultValue={to} /></Field><Button variant="secondary">Apply</Button>
    </form>}
    {!rows.length ? <EmptyState title="No matching records" /> : <Table>
      <thead><tr>{headers.map((h) => <Th key={h}>{h}</Th>)}</tr></thead>
      <tbody>{rows.slice((page-1)*30,page*30).map((row,i) => {
        const url = links[(page-1)*30+i];
        return <tr key={i}>{row.map((cell,j) => <Td key={j} label={headers[j]}>{!j && url ? <Link href={url} className="font-bold text-brand">{cell}</Link> : headers[j].endsWith("(₹)") ? formatINR(Math.round(Number(cell) * 100)) : cell}</Td>)}</tr>;
      })}</tbody>
    </Table>}
    {page > 1 && <LinkButton variant="ghost" href={"?" + query + "&page=" + (page-1)}>Previous</LinkButton>}
    {page*30 < rows.length && <LinkButton variant="ghost" href={"?" + query + "&page=" + (page+1)}>Next</LinkButton>}
  </>;
}
