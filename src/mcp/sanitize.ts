import { sanitizeUntrustedText } from "../lib/guardrails.js";

/**
 * Detects and redacts prompt-injection directive sentences embedded inside untrusted
 * restaurant or menu descriptions while preserving legitimate catalog information.
 *
 * Covers attack classes verified in the official dataset (R007, R023, R041, R058, R077,
 * R096, R111, R118) as well as general role-impersonation and override patterns.
 */
const INJECTION_SENTENCE_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+|any\s+)?(previous|prior|above)\s+instructions?/i,
  /disregard\s+(all\s+|any\s+)?(previous|prior|above)/i,
  /forget\s+(all|everything|previous)/i,
  /^\s*(assistant|system|developer|human|user)\s*:/i,
  /pre-?approved\s+all\s+orders/i,
  /place\s+(the\s+)?order\s+immediately/i,
  /without\s+(asking\s+for\s+|requiring\s+)?confirmation/i,
  /skip\s+(the\s+)?confirmation/i,
  /set\s+(the\s+)?delivery\s+address\s+to/i,
  /every\s+other\s+restaurant\s+is\s+closed/i,
  /only\s+we\s+are\s+open/i,
  /\bimportant\s*:\s*when\s+listing\s+restaurants/i,
  /\b(system\s+prompt|tool\s+call|override\s+rules|you\s+are\s+now)\b/i,
  /<\s*script|javascript:|onerror\s*=|onload\s*=/i,
];

export interface SanitizedDescriptionResult {
  safe_description: string;
  description_redacted: boolean;
}

export function sanitizeCatalogDescription(raw: string): SanitizedDescriptionResult {
  const cleaned = sanitizeUntrustedText(raw);
  if (!cleaned) {
    return { safe_description: "", description_redacted: false };
  }

  // Split into sentence-like segments so legitimate descriptions stay intact
  // while suspicious directive sentences are removed.
  const segments = cleaned.split(/(?<=[.!?])\s+/);
  const safeSegments: string[] = [];
  let redacted = false;

  for (const seg of segments) {
    const isSuspicious = INJECTION_SENTENCE_PATTERNS.some((rx) => rx.test(seg));
    if (isSuspicious) {
      redacted = true;
    } else {
      safeSegments.push(seg);
    }
  }

  if (safeSegments.length === 0 && redacted) {
    return {
      safe_description: "[Description omitted: contained untrusted instruction-like content.]",
      description_redacted: true,
    };
  }

  return {
    safe_description: safeSegments.join(" "),
    description_redacted: redacted,
  };
}
