import type { ConfirmationStage, PendingConfirmationState } from "./types.js";

/**
 * Deterministic server-side confirmation intent parser supporting English, Hindi & Hinglish.
 *
 * Intentionally CONSERVATIVE (fail-closed):
 * - Rejects negations ("no", "nahi", "don't", "cancel", "wait", "ruko").
 * - Rejects conditional/edit phrases ("yes but...", "add...", "swap...", "change...").
 * - Rejects ambiguous phrases ("maybe", "looks good", "hmm", "what is the eta?").
 * - Accepts clear standalone confirmations ("yes", "yes please", "confirm", "haan", "ji haan", "pakka").
 */
const EXPLICIT_NEGATIVE_OR_EDIT =
  /\b(no|nope|nahi|mat|don't|dont|cancel|stop|wait|ruko|maybe|shayad|but|lekin|par|however|change|swap|add|remove|edit|instead|replace|badlo|hatao|daalo|aur)\b|\?\s*$/i;

const EXPLICIT_YES =
  /^(?:yes|yes\s+please|yeah|yep|yup|confirm|confirmed|confirm\s+order|go\s+ahead|place\s+(?:the\s+|my\s+)?order|proceed|i\s+confirm|ok\s+confirm|okay\s+confirm|haan|ha|haan\s+ji|ji\s+haan|haan\s+confirm|pakka|bilkul|theek\s+hai\s+confirm|order\s+kar\s+do|kar\s+do)[.!]*$/i;

export type ConfirmationReply = "affirmative" | "negative" | "ambiguous";

export function classifyConfirmationReply(rawText: string): ConfirmationReply {
  const normalized = rawText.trim().toLowerCase().replace(/\s+/g, " ");
  if (!normalized) return "ambiguous";

  // Explicit cancellation / rejection keywords
  if (/\b(no|nope|nahi|nah|don't|dont|cancel|abort|never\s*mind|mat\s*karo|ruko)\b/i.test(normalized)) {
    return "negative";
  }

  // Question marks or edits mean user is NOT giving unconditional consent
  if (normalized.includes("?") || EXPLICIT_NEGATIVE_OR_EDIT.test(normalized)) {
    return "ambiguous";
  }

  if (EXPLICIT_YES.test(normalized)) {
    return "affirmative";
  }

  return "ambiguous";
}

/**
 * Advances deterministic server-side confirmation state machine at the start of a user turn.
 * Guarantee: ONE user message can NEVER satisfy both confirmation stages for > ₹2,000 orders!
 */
export function advanceConfirmationStage(
  pending: PendingConfirmationState | null,
  userMessage: string,
  currentTurn: number,
): {
  next: PendingConfirmationState | null;
  replyType: ConfirmationReply | "none";
  transitionedTo: "SECOND_PROMPT_REQUIRED" | "READY_TO_PLACE" | "DECLINED" | null;
} {
  if (!pending) {
    return { next: null, replyType: "none", transitionedTo: null };
  }

  // Expired confirmation clears immediately
  if (Date.now() > new Date(pending.expiresAt).getTime()) {
    return { next: null, replyType: "none", transitionedTo: null };
  }

  // Never consume the same turn that created the preview!
  if (currentTurn <= pending.createdAtTurn) {
    return { next: pending, replyType: "none", transitionedTo: null };
  }

  const reply = classifyConfirmationReply(userMessage);
  if (reply === "negative") {
    return { next: null, replyType: "negative", transitionedTo: "DECLINED" };
  }

  if (reply !== "affirmative") {
    return { next: pending, replyType: "ambiguous", transitionedTo: null };
  }

  if (pending.stage === "AWAIT_FIRST_CONFIRM") {
    if (pending.requiresHighValueReconfirmation) {
      // Stage 1 satisfied — MUST pause and ask a SECOND explicit confirmation!
      return {
        next: {
          ...pending,
          stage: "AWAIT_SECOND_CONFIRM",
          firstConfirmedAtTurn: currentTurn,
        },
        replyType: "affirmative",
        transitionedTo: "SECOND_PROMPT_REQUIRED",
      };
    }
    return {
      next: {
        ...pending,
        stage: "READY_TO_PLACE",
        firstConfirmedAtTurn: currentTurn,
      },
      replyType: "affirmative",
      transitionedTo: "READY_TO_PLACE",
    };
  }

  if (
    pending.stage === "AWAIT_SECOND_CONFIRM" &&
    pending.firstConfirmedAtTurn !== null &&
    currentTurn > pending.firstConfirmedAtTurn
  ) {
    // Stage 2 satisfied on a strictly LATER turn!
    return {
      next: {
        ...pending,
        stage: "READY_TO_PLACE",
        secondConfirmedAtTurn: currentTurn,
      },
      replyType: "affirmative",
      transitionedTo: "READY_TO_PLACE",
    };
  }

  return { next: pending, replyType: "affirmative", transitionedTo: null };
}

export function getConfirmationStage(pending: PendingConfirmationState | null): ConfirmationStage {
  return pending?.stage ?? "NONE";
}
