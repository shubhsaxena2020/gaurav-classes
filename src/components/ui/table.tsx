import { cn } from "@/lib/utils";

/**
 * Data table: sticky header on desktop; on phones every row turns into a card and each cell shows its column name
 * (give each <Td> a `label`). Wrap rows as usual: <Table><thead>...</thead><tbody><tr><Td label="Name">...</Td></tr></tbody></Table>.
 */
export function Table({ className, ...p }: React.TableHTMLAttributes<HTMLTableElement>) {
  return (
    <div className="gc-table-wrap overflow-x-auto rounded-2xl border border-line bg-surface shadow-card">
      <table className={cn("gc-table w-full text-sm", className)} {...p} />
    </div>
  );
}
export function Th({ className, ...p }: React.ThHTMLAttributes<HTMLTableCellElement>) {
  return <th className={cn("sticky top-0 z-[1] whitespace-nowrap border-b border-line bg-surface-2 px-4 py-3 text-left text-xs font-bold text-muted", className)} {...p} />;
}
export function Td({ label, className, ...p }: React.TdHTMLAttributes<HTMLTableCellElement> & { label?: string }) {
  return <td data-label={label} className={cn("border-b border-line/70 px-4 py-3 align-middle", className)} {...p} />;
}
