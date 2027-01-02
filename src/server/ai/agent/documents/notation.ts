const superscript = "⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺", subscript = "₀₁₂₃₄₅₆₇₈₉";
const digits = "0123456789-+";
const script = (s: string, alphabet: string) => Array.from(s, c => alphabet[digits.indexOf(c)]).join("");

// Keep dates, file paths and multi-part ratios as written.
export function notation(s: string) {
  return s.replace(/\\?sqrt\s*[{(]([^{}()\n]+)[})]/gi, (_, x: string) => "√" + (/^\w+$/.test(x) ? x : "(" + x + ")"))
    .replace(/(?<=[\w)])\s*\^\s*(?:\{([+-]?\d+)\}|([+-]?\d+))(?![\d.]*\d)/g,
      (_, a: string, b: string) => script(a || b, superscript))
    .replace(/\\frac\{(\d+)\}\{(\d+)\}/g, "$1/$2")
    .replace(/(?<![\w/.])(\d{1,3})\/(\d{1,3})(?![\w/]|\.\d)/g,
      (_, a: string, b: string) => script(a, superscript) + "⁄" + script(b, subscript));
}

// Hind has a radical and fraction slash but lacks subscript and most superscript digits.
export function mathRuns(text: string, convert = true) {
  return (convert ? notation(text) : text).split(/([⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]+|[₀-₉]+)/).filter(Boolean).map(value => {
    const high = superscript.includes(value[0]), low = subscript.includes(value[0]);
    const alphabet = high ? superscript : subscript;
    return { value: high || low ? Array.from(value, c => digits[alphabet.indexOf(c)]).join("") : value, high, low };
  });
}
