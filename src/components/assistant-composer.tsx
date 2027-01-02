"use client";

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowUp, Camera, Mic, Paperclip, Square, X } from "lucide-react";
import { IconButton } from "@/components/ui";

type Recognition = {
  lang: string;
  onresult: (event: { results: { transcript: string }[][] }) => void;
  onerror: () => void;
  onend: () => void;
  start(): void;
  stop(): void;
  abort(): void;
};
type Speech = new () => Recognition;
function speechApi() {
  const browser = window as Window & { SpeechRecognition?: Speech; webkitSpeechRecognition?: Speech };
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}
const subscribe = () => () => {};

type ComposerProps = {
  active: boolean;
  focus?: number;
  pending: boolean;
  disabled: boolean;
  text: string;
  setText: (text: string) => void;
  files: File[];
  setFiles: (files: File[]) => void;
  send: () => void;
  stop: () => void;
};

export function Composer({ active, focus, pending, disabled, text, setText, files, setFiles, send, stop }: ComposerProps) {
  const picker = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    // Adopt text entered before hydration, before a controlled render can clear it.
    const draft = input.current?.value;
    if (draft) setText(draft);
  }, [setText]);
  useEffect(() => {
    if (focus) {
      input.current?.focus({ preventScroll: true });
      input.current?.setSelectionRange(input.current.value.length, input.current.value.length);
    }
  }, [focus]);
  const speech = useRef<Recognition | null>(null);
  const [listening, setListening] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const SpeechRecognition = useSyncExternalStore(subscribe, speechApi, () => undefined);
  useEffect(() => () => { speech.current?.abort(); }, []);

  function dictate() {
    if (!SpeechRecognition) return;
    if (speech.current) return speech.current.stop();
    const mic = new SpeechRecognition();
    mic.lang = "en-IN";
    mic.onresult = e => {
      const result = e.results[0][0].transcript;
      setText([input.current?.value.trim(), result].filter(Boolean).join(" ").slice(0, 12000));
      input.current?.focus();
    };
    mic.onerror = () => setError("Couldn’t hear you. Check microphone access or type your message.");
    mic.onend = () => { speech.current = null; setListening(false); };
    setError("");
    try {
      mic.start();
      speech.current = mic;
      setListening(true);
    } catch {
      mic.onerror();
    }
  }

  function addFiles(list: FileList) {
    if (pending) return;
    if (files.length + list.length > 5) return setError("Attach up to five files at a time.");
    for (const file of Array.from(list)) {
      if (!/\.(pdf|docx|txt|xlsx|csv|pptx|jpe?g|png|webp)$/i.test(file.name)) return setError("Choose PDF, Word, Excel, CSV, PowerPoint, text, JPG, PNG or WebP.");
      if (!file.size || (file.size > 5 * 1024 * 1024 && !/\.(jpe?g|png|webp)$/i.test(file.name)))
        return setError(file.name + " must be a non-empty file up to 5 MB.");
    }
    setError("");
    setFiles([...files, ...Array.from(list)]);
    input.current?.focus();
  }

  const ready = !disabled && !listening && !!text.trim();
  return <form className={'rounded-[1.6rem] border bg-surface p-2 shadow-[0_4px_22px_-9px_rgb(26_26_29/0.2)] transition-colors focus-within:border-brand/60 ' + (dragging ? "border-brand ring-2 ring-brand" : "border-line")}
    onSubmit={e => { e.preventDefault(); if (ready) send(); }}
    onDragOver={e => { e.preventDefault(); setDragging(true); }}
    onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false); }}
    onDrop={e => { e.preventDefault(); setDragging(false); addFiles(e.dataTransfer.files); }}>
    {files.length > 0 && <ul className="flex max-h-24 flex-wrap gap-1.5 overflow-auto px-2 pt-1">
      {files.map((file, i) => <li key={i} className="flex max-w-full items-center gap-1 rounded-xl bg-surface-2 pl-3 text-sm">
        <span className="truncate">{file.name}</span>
        <IconButton type="button" disabled={pending} label={"Remove " + file.name} onClick={() => { setFiles(files.filter((_, j) => j !== i)); setError(""); }}><X size={16} aria-hidden /></IconButton>
      </li>)}
    </ul>}
    {files.length > 0 && <p className="px-3 pt-1 text-xs text-muted">
      Photos and scanned pages go to the AI service for reading, including any visible names.
    </p>}
    <textarea ref={input} data-autofocus data-testid="assistant-input" aria-label="Message Ask AI"
      className={"block max-h-[min(20dvh,9rem)] w-full resize-none bg-transparent px-3 py-2 text-base leading-6 [field-sizing:content] placeholder:text-muted " + (active ? "min-h-10" : "min-h-14")}
      rows={active ? 1 : 2} maxLength={12000} value={text} onChange={e => { setText(e.target.value); setError(""); }}
      onKeyDown={e => {
        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
          e.preventDefault();
          if (ready) send();
        }
      }}
      onPaste={e => {
        if (e.clipboardData.files.length) { e.preventDefault(); addFiles(e.clipboardData.files); }
      }}
      placeholder={dragging ? "Drop files here" : listening ? "Listening…" : pending ? "Write a follow-up" : "What would you like to do?"} />
    {error && <p className="px-3 py-1 text-sm text-bad" role="alert">{error}</p>}
    <div className="@container flex items-center gap-1">
      <input ref={picker} hidden type="file" multiple accept=".pdf,.docx,.txt,.xlsx,.csv,.pptx,image/jpeg,image/png,image/webp" onChange={e => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
      <input ref={camera} hidden type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={e => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
      <button type="button" disabled={pending} onClick={() => picker.current?.click()} title="Attach" className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full px-3 text-sm font-semibold text-muted hover:bg-surface-2 disabled:opacity-50">
        <Paperclip size={18} aria-hidden /> <span className="@max-[17rem]:sr-only">Attach</span>
      </button>
      <IconButton label="Take a photo" type="button" className="size-11 rounded-full sm:hidden" disabled={pending} onClick={() => camera.current?.click()}><Camera size={19} aria-hidden /></IconButton>
      <div className="ml-auto" />
      {text.length > 11000 && <span className="text-xs text-muted">{text.length}/12000</span>}
      {SpeechRecognition && !pending && <IconButton label={listening ? "Stop dictation" : "Dictate message"} type="button" aria-pressed={listening} className="size-11 rounded-full aria-pressed:bg-brand-tint aria-pressed:text-brand" onClick={dictate}><Mic size={20} aria-hidden /></IconButton>}
      {pending ? <IconButton key="stop" label="Stop" type="button" className="size-11 rounded-full bg-foreground text-background hover:bg-foreground hover:text-background" onClick={e => { e.preventDefault(); stop(); }}><Square size={16} fill="currentColor" aria-hidden /></IconButton>
        : <IconButton key="send" label="Send" type="submit" data-testid="assistant-send" variant="primary" disabled={!ready} className="size-11 rounded-full"><ArrowUp size={22} aria-hidden /></IconButton>}
    </div>
  </form>;
}
