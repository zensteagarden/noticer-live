// One small schema language, used two ways:
//  1. compiled into the pytest rule set that the Noticer gateway runs (the verdict), and
//  2. walked locally to describe *where* the drift is (the human-readable diff).
// The local walk never decides PASS/FAIL. Only the gateway does.

export type Spec =
  | { type: "object"; required?: Record<string, Spec>; exactKeys?: boolean }
  | { type: "array"; items?: Spec; minItems?: number; maxItems?: number }
  | { type: "string"; enum?: string[]; equals?: string; nonEmpty?: boolean }
  | { type: "integer"; min?: number; equals?: number }
  | { type: "boolean"; equals?: boolean };

export interface Violation {
  path: string;
  expected: string;
  got: string;
}

const show = (v: unknown) => {
  const s = JSON.stringify(v);
  return s === undefined ? String(v) : s.length > 120 ? `${s.slice(0, 120)}…` : s;
};
const kind = (v: unknown) =>
  v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v;

export function diffAgainstSpec(spec: Spec, value: unknown, path = "$", out: Violation[] = []): Violation[] {
  if (out.length >= 50) return out;
  switch (spec.type) {
    case "object": {
      if (kind(value) !== "object") return push(out, path, "object", kind(value));
      const obj = value as Record<string, unknown>;
      for (const [k, sub] of Object.entries(spec.required ?? {})) {
        if (!(k in obj)) push(out, `${path}.${k}`, `present (${sub.type})`, "missing");
        else diffAgainstSpec(sub, obj[k], `${path}.${k}`, out);
      }
      if (spec.exactKeys) {
        const extra = Object.keys(obj).filter((k) => !(k in (spec.required ?? {})));
        if (extra.length) push(out, path, `exactly keys [${Object.keys(spec.required ?? {}).join(", ")}]`, `extra keys [${extra.join(", ")}]`);
      }
      return out;
    }
    case "array": {
      if (!Array.isArray(value)) return push(out, path, "array", kind(value));
      if (spec.minItems !== undefined && value.length < spec.minItems) push(out, path, `at least ${spec.minItems} items`, `${value.length} items`);
      if (spec.maxItems !== undefined && value.length > spec.maxItems) push(out, path, `at most ${spec.maxItems} items`, `${value.length} items`);
      if (spec.items) value.forEach((v, i) => diffAgainstSpec(spec.items!, v, `${path}[${i}]`, out));
      return out;
    }
    case "string": {
      if (typeof value !== "string") return push(out, path, "string", kind(value));
      if (spec.nonEmpty && !value.trim()) push(out, path, "non-empty string", show(value));
      if (spec.enum && !spec.enum.includes(value)) push(out, path, `one of ${spec.enum.join(" | ")}`, show(value));
      if (spec.equals !== undefined && value !== spec.equals) push(out, path, show(spec.equals), show(value));
      return out;
    }
    case "integer": {
      if (kind(value) !== "integer") return push(out, path, "integer", kind(value));
      const n = value as number;
      if (spec.min !== undefined && n < spec.min) push(out, path, `>= ${spec.min}`, String(n));
      if (spec.equals !== undefined && n !== spec.equals) push(out, path, String(spec.equals), String(n));
      return out;
    }
    case "boolean": {
      if (typeof value !== "boolean") return push(out, path, "boolean", kind(value));
      if (spec.equals !== undefined && value !== spec.equals) push(out, path, String(spec.equals), String(value));
      return out;
    }
  }
}

function push(out: Violation[], path: string, expected: string, got: string) {
  out.push({ path, expected, got });
  return out;
}

/** The same validator, in Python, for the gateway's pytest sandbox. */
export function pythonValidator(spec: Spec): string {
  // JSON.stringify twice gives a valid (ASCII) Python string literal containing the spec JSON.
  const specLiteral = JSON.stringify(JSON.stringify(spec));
  return `import json

SPEC = json.loads(${specLiteral})


def _kind(v):
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "boolean"
    if isinstance(v, int):
        return "integer"
    if isinstance(v, float):
        return "number"
    if isinstance(v, str):
        return "string"
    if isinstance(v, list):
        return "array"
    if isinstance(v, dict):
        return "object"
    return type(v).__name__


def check(spec, value, path, errs):
    t = spec["type"]
    if _kind(value) != t:
        errs.append((path, t, _kind(value)))
        return
    if t == "object":
        req = spec.get("required", {})
        for k, sub in req.items():
            if k not in value:
                errs.append((path + "." + k, "present", "missing"))
            else:
                check(sub, value[k], path + "." + k, errs)
        if spec.get("exactKeys"):
            extra = sorted(set(value) - set(req))
            if extra:
                errs.append((path, "exact keys", "extra " + ",".join(extra)))
    elif t == "array":
        if "minItems" in spec and len(value) < spec["minItems"]:
            errs.append((path, "minItems", len(value)))
        if "maxItems" in spec and len(value) > spec["maxItems"]:
            errs.append((path, "maxItems", len(value)))
        if "items" in spec:
            for i, v in enumerate(value):
                check(spec["items"], v, path + "[" + str(i) + "]", errs)
    elif t == "string":
        if spec.get("nonEmpty") and not value.strip():
            errs.append((path, "nonEmpty", value))
        if "enum" in spec and value not in spec["enum"]:
            errs.append((path, "enum", value))
        if "equals" in spec and value != spec["equals"]:
            errs.append((path, "equals", value))
    elif t == "integer":
        if "min" in spec and value < spec["min"]:
            errs.append((path, "min", value))
        if "equals" in spec and value != spec["equals"]:
            errs.append((path, "equals", value))
    elif t == "boolean":
        if "equals" in spec and value != spec["equals"]:
            errs.append((path, "equals", value))
`;
}
