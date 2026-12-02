import { FeesNav } from "@/components/fees-nav";

export default function FeesLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <FeesNav />
      {children}
    </>
  );
}
