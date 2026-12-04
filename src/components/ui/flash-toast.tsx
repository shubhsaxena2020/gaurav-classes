"use client";

import { useEffect } from "react";
import { toast } from "@/components/ui/toast";

/** Shows one success toast when a page opens after an action (the action redirects with ?added=1), then removes the flag from the URL so a reload does not repeat it. */
export function FlashToast({ message }: { message: string }) {
  useEffect(() => {
    toast.success(message);
    const u = new URL(location.href);
    u.searchParams.delete("added");
    history.replaceState(history.state, "", u.pathname + u.search);
  }, [message]);
  return null;
}
