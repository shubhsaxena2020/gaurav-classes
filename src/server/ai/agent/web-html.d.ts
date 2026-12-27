declare module "next/dist/compiled/node-html-parser" {
  interface Element {
    text: string;
    structuredText: string;
    getAttribute(name: string): string | undefined;
    remove(): void;
    set_content(content: string): void;
    querySelector(selector: string): Element | null;
    querySelectorAll(selector: string): Element[];
  }
  export function parse(html: string): Element;
}
