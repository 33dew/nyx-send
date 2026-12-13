export type Variables = Record<string, unknown>;

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ESCAPES[c]!);
}

function lookup(vars: Variables, path: string): unknown {
  if (path === ".") return vars["."];
  let current: unknown = vars;
  for (const part of path.split(".")) {
    if (current === null || current === undefined || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function stringify(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function truthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  return Boolean(value) && value !== "false" && value !== "0";
}

const TAG = /\{\{\{\s*([\w.]+)\s*\}\}\}|\{\{\s*([#^/])\s*([\w.]+)\s*\}\}|\{\{\s*([\w.]+)(?:\s*\|\s*"((?:[^"\\]|\\.)*)")?\s*\}\}/g;

interface Node {
  kind: "text" | "var" | "raw" | "section" | "inverted";
  value: string;
  fallback?: string;
  children?: Node[];
}

function parse(source: string): Node[] {
  const root: Node[] = [];
  const stack: { name: string; nodes: Node[] }[] = [{ name: "", nodes: root }];
  let last = 0;
  for (const match of source.matchAll(TAG)) {
    const top = stack[stack.length - 1]!;
    if (match.index! > last) top.nodes.push({ kind: "text", value: source.slice(last, match.index) });
    last = match.index! + match[0].length;
    if (match[1]) top.nodes.push({ kind: "raw", value: match[1] });
    else if (match[2]) {
      const name = match[3]!;
      if (match[2] === "/") {
        if (stack.length > 1 && top.name === name) stack.pop();
        else throw new TemplateError(`Unexpected {{/${name}}}`);
      } else {
        const node: Node = { kind: match[2] === "#" ? "section" : "inverted", value: name, children: [] };
        top.nodes.push(node);
        stack.push({ name, nodes: node.children! });
      }
    } else top.nodes.push({ kind: "var", value: match[4]!, fallback: match[5]?.replace(/\\(.)/g, "$1") });
  }
  if (stack.length > 1) throw new TemplateError(`Missing {{/${stack[stack.length - 1]!.name}}}`);
  if (last < source.length) root.push({ kind: "text", value: source.slice(last) });
  return root;
}

export class TemplateError extends Error {}

function renderNodes(nodes: Node[], vars: Variables, escape: boolean): string {
  let out = "";
  for (const node of nodes) {
    switch (node.kind) {
      case "text":
        out += node.value;
        break;
      case "var": {
        const value = lookup(vars, node.value);
        const text = value === undefined || value === null || value === "" ? (node.fallback ?? "") : stringify(value);
        out += escape ? escapeHtml(text) : text;
        break;
      }
      case "raw":
        out += stringify(lookup(vars, node.value));
        break;
      case "section": {
        const value = lookup(vars, node.value);
        if (Array.isArray(value)) {
          for (const item of value) {
            const scope = item !== null && typeof item === "object" ? { ...vars, ...(item as Variables), ".": item } : { ...vars, ".": item };
            out += renderNodes(node.children!, scope, escape);
          }
        } else if (truthy(value)) {
          const scope = value !== null && typeof value === "object" ? { ...vars, ...(value as Variables) } : vars;
          out += renderNodes(node.children!, scope, escape);
        }
        break;
      }
      case "inverted":
        if (!truthy(lookup(vars, node.value))) out += renderNodes(node.children!, vars, escape);
        break;
    }
  }
  return out;
}

export function render(source: string, vars: Variables, options: { html: boolean }): string {
  return renderNodes(parse(source), vars, options.html);
}

export function validate(source: string): string | null {
  try {
    parse(source);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

function collect(nodes: Node[], names: Set<string>): void {
  for (const node of nodes) {
    if (node.kind === "var" || node.kind === "raw") {
      if (node.value !== ".") names.add(node.value.split(".")[0]!);
    } else if (node.kind === "section" || node.kind === "inverted") {
      names.add(node.value.split(".")[0]!);
      if (node.kind === "inverted") collect(node.children!, names);
    }
  }
}

export function variablesOf(...sources: string[]): string[] {
  const names = new Set<string>();
  for (const source of sources) {
    try {
      collect(parse(source), names);
    } catch {
      continue;
    }
  }
  return [...names];
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script|head)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<a\s[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href: string, label: string) => {
      const text = label.replace(/<[^>]+>/g, "").trim();
      return text && text !== href ? `${text} (${href})` : href;
    })
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|tr|table|ul|ol|blockquote)>/gi, "\n\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<\/li>/gi, "\n")
    .replace(/<\/t[dh]>/gi, "  ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
