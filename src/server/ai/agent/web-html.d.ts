declare module "next/dist/compiled/node-html-parser" {
  interface Element {
    text: string;
    structuredText: string;
    remove(): void;
    querySelector(selector: string): Element | null;
    querySelectorAll(selector: string): Element[];
  }
  export function parse(html: string): Element;
}
