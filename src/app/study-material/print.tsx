"use client";

import { Printer } from "lucide-react";
import s from "@/components/intro/intro.module.css";

export function PrintSheets() {
  return <button className={s.action} onClick={() => window.print()}><Printer />Print or save as PDF</button>;
}
