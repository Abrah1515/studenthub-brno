import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

let root;

export function initialize(url) {
  root = new URL(url);
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "server-only") return { url: "data:text/javascript,export%20{}", shortCircuit: true };
  if (specifier.startsWith("@/")) {
    const target = new URL(specifier.slice(2), root);
    for (const candidate of [new URL(target.href + ".ts"), new URL(target.href + "/index.ts")]) {
      if (existsSync(fileURLToPath(candidate))) return nextResolve(candidate.href, context);
    }
  }
  return nextResolve(specifier, context);
}
