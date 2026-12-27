"use client";

import { useState } from "react";
import s from "./passbook.module.css";

export function Passbook() {
  const [rate, change] = useState(4);
  const interest = rate * 100;
  return (
    <div className={s.book}>
      <label>Annual interest <strong>{rate}%</strong>
        <input aria-label="Annual interest rate" type="range" min={1} max={12} value={rate}
          aria-valuetext={rate + " per cent"} onChange={e => change(+e.target.value)} />
      </label>
      <dl>
        <div><dt>Opening deposit</dt><dd>₹5,000</dd></div>
        <div><dt>Interest over 2 years</dt><dd>+ ₹{interest.toLocaleString("en-IN")}</dd></div>
        <div><dt>Closing balance</dt><dd>₹{(5000 + interest).toLocaleString("en-IN")}</dd></div>
      </dl>
      <p role="status">{rate === 8 ? "Exactly right! ₹400 each year is 8% of ₹5,000. Both years earn interest on the original deposit." :
        `₹${Math.abs(800 - interest)} ${rate < 8 ? "short" : "over"}. Each 1% adds ₹50 a year, or ₹100 over two years.`}</p>
    </div>
  );
}
