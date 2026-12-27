import type { ReactNode } from "react";
import "./classes.css";

export default function LiveLayout({ children }: { children: ReactNode }) {
  return <div className="live-classes min-w-0 max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11 max-sm:[&_a.press]:min-h-11 max-sm:[&_input:not([type=checkbox])]:min-h-11 max-sm:[&_select]:min-h-11 max-sm:[&_.text-xs]:text-sm">
    {children}
  </div>;
}
