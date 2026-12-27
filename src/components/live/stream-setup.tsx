"use client";

import { useState, useTransition } from "react";
import { revealStream } from "@/app/(app)/classes/google";
import { HostStart } from "./host-start";
import { Button, Card, Field, FormMessage, Input } from "@/components/ui";

export function StreamSetup({ id }: { id: string }) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof revealStream>>>();
  const [pending, run] = useTransition();
  return <Card className="mb-4 space-y-3 p-5 text-sm">
    <h2 className="text-lg font-bold">Go live on YouTube</h2>
    <p>In OBS, choose YouTube RTMPS under Settings → Stream, enter the key and press Start Streaming. Keep the key secret.</p>
    <Button variant="secondary" loading={pending} onClick={() => {
      if (result?.value) setResult(undefined);
      else run(async () => setResult(await revealStream(id)));
    }}>{result?.value ? "Hide stream key" : "Show stream key"}</Button>
    {result?.value && <>
      <Field label="Server"><Input readOnly value={result.value.server} /></Field>
      <Field label="Stream key"><Input readOnly value={result.value.key} onFocus={e => e.target.select()} /></Field>
    </>}
    <FormMessage state={{ error: result?.error }} />
    <p>For a phone or webcam broadcast you scheduled on YouTube, open Go live in the YouTube app or <a className="font-bold text-brand" href="https://studio.youtube.com/" target="_blank" rel="noopener noreferrer">YouTube Studio</a> and select that broadcast. A new dashboard stream requires an encoder such as OBS.</p>
    <p className="font-semibold">Students will be notified when YouTube confirms you are live.</p>
    <HostStart id={id} inRoom />
  </Card>;
}
