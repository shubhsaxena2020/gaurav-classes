import Link from "@/components/ui/link";
import { buttonClass } from "@/components/ui";

export default function NotFound() {
  return (
    <main className="grid min-h-screen place-items-center px-6">
      <div className="max-w-md text-center">
        <p className="text-sm font-bold uppercase tracking-widest text-accent">404</p>
        <h1 className="mt-2 text-2xl font-extrabold tracking-tight">We could not find that page</h1>
        <Link href="/" className={buttonClass("primary", "md", "mt-6")}>
          Back to home
        </Link>
      </div>
    </main>
  );
}
