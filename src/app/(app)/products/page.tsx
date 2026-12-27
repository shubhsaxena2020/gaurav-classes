import { notFound } from "next/navigation";
import { requirePath, scopeOf } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { getDb, isDemoMode } from "@/db";
import { formatINR } from "@/lib/money";
import { workableBatches } from "@/server/access";
import { catalogue } from "@/server/store-products";
import { Catalogue } from "@/components/store/catalogue";
import { ProductEditor } from "@/components/store/staff";
import { Badge, LinkButton, PageHeader } from "@/components/ui";
import { Table, Td, Th } from "@/components/ui/table";

export default async function Products({ searchParams }: { searchParams: Promise<{ edit?: string }> }) {
  const user = await requirePath("/products");
  const db = await getDb();
  const scope = scopeOf(user);
  const { items, branch } = await catalogue(db, scope);
  const { edit } = await searchParams;
  if (!can(user.role, "store.manage") || edit === "view") return <Catalogue readOnly items={items.filter((p) => p.active)} payee={branch} demo={isDemoMode() || process.env.DEMO_PILOT === "1"} token="" />;
  if (edit) {
    const item = items.find((p) => p.id === edit);
    if (!item && edit !== "new") notFound();
    const batches = (await workableBatches(db, scope)).filter((b) => b.active && b.branchId === branch.id);
    return <><PageHeader title={item ? "Edit product" : "Add product"} /><ProductEditor item={item} batches={batches} /></>;
  }
  return <>
    <PageHeader title="Store products" subtitle={isDemoMode() ? "Sample prices and stock" : "Manage prices and stock"} actions={<>
      <LinkButton href="/orders/reports" variant="ghost">Sales reports</LinkButton><LinkButton href="/products?edit=view" variant="secondary">View catalogue</LinkButton>
      <LinkButton href="/products?edit=new">Add product</LinkButton></>} />
    <Table><thead><tr>{["Product", "Type", "Price", "MRP", "Stock", "Visibility", ""].map((s) => <Th key={s}>{s}</Th>)}</tr></thead>
      <tbody>{items.map((p) => <tr key={p.id}>
        <Td label="Product" className="font-semibold">{p.name}</Td><Td label="Type">{p.kind}</Td>
        <Td label="Price">{formatINR(p.price)}</Td><Td label="MRP">{formatINR(p.mrp)}</Td>
        <Td label="Stock">{p.batchId ? "Digital" : p.stock <= 5 ? <Badge tone="warn">{p.stock} left</Badge> : p.stock}</Td>
        <Td label="Visibility"><Badge tone={p.active ? "ok" : "neutral"}>{p.active ? "Active" : "Hidden"}</Badge></Td>
        <Td><LinkButton size="sm" variant="secondary" href={"/products?edit=" + p.id}>Edit</LinkButton></Td>
      </tr>)}</tbody>
    </Table>
  </>;
}
