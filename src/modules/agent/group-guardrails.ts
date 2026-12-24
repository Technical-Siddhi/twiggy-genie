import { Prisma, type PrismaClient } from "../../generated/prisma/client.js";
import { AppError } from "../../lib/errors.js";
import { normalizeAllergen } from "../../lib/guardrails.js";

type DbClient = PrismaClient | Prisma.TransactionClient;

export interface GroupDietMix {
  veg: number;
  jain: number;
  eggetarian: number;
  nonveg: number;
}

export interface GroupConstraints {
  active: true;
  groupSize: number | null;
  maxBudget: number | null;
  excludedAllergens: string[];
  dietMix: GroupDietMix;
  /** True when EVERY dish must be vegetarian (no egg/nonveg guests specified). */
  strictVegOnly: boolean;
  /** True when EVERY dish must be Jain-friendly. */
  strictJainOnly: boolean;
  /** Minimum total quantity of Jain-friendly dishes required in cart before preview/place. */
  minJainQuantity: number;
  sourceTurn: number;
}

const WORD_NUMBERS: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  twelve: 12,
};

function parseCountToken(raw: string | undefined): number | null {
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (WORD_NUMBERS[lower] !== undefined) return WORD_NUMBERS[lower];
  const n = Number(lower);
  return Number.isInteger(n) && n >= 1 && n <= 50 ? n : null;
}

const KNOWN_ALLERGEN_PATTERNS: Array<{ canonical: string; re: RegExp }> = [
  { canonical: "peanut", re: /\bpeanuts?\b/i },
  { canonical: "tree_nut", re: /\b(tree[_\s-]?nuts?|almonds?|cashews?|walnuts?|pistachios?)\b/i },
  { canonical: "dairy", re: /\b(dairy|milk|lactose)\b/i },
  { canonical: "gluten", re: /\b(gluten|wheat)\b/i },
  { canonical: "soy", re: /\b(soy|soya)\b/i },
  { canonical: "shellfish", re: /\b(shellfish|shrimp|prawn|crab|lobster)\b/i },
  { canonical: "egg", re: /\b(eggs?|eggy)\b/i },
];

export function isGroupResetRequest(message: string): boolean {
  return /\b(cancel group|reset group|just for me|solo order|individual order|not a group)\b/i.test(
    message,
  );
}

/**
 * Deterministically extracts group ordering constraints from natural language.
 * Returns null if the message does not establish or modify a group order.
 */
export function parseGroupConstraints(
  message: string,
  turn: number,
  existing: GroupConstraints | null = null,
): GroupConstraints | null {
  const lower = message.toLowerCase();
  const groupTrigger =
    /\bfor\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|twelve)\s*(?:people|persons|guests|friends|colleagues|members|pax)\b/i;
  const groupMatch = message.match(groupTrigger);

  const hasDietCue =
    /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:are\s+)?(?:veg(?:etarian)?|jain|egg(?:etarian)?|non[\s-]?veg)\b/i.test(
      message,
    );
  const hasGroupWord = /\b(group|office order|team dinner|team lunch|party order)\b/i.test(lower);

  if (!groupMatch && !hasDietCue && !hasGroupWord && !existing) {
    return null;
  }
  // If no new group cue at all and we already have active constraints, keep existing unchanged.
  // Do NOT let solo discovery queries like "suggest something under ₹250" overwrite group maxBudget!
  if (!groupMatch && !hasDietCue && !hasGroupWord && existing) {
    const explicitGroupBudget =
      /\b(?:group|total|combined|everyone|all\s+of\s+us)\b/i.test(lower) &&
      /\b(?:budget|under|within|max)\b/i.test(lower);
    if (!explicitGroupBudget) return existing;
    const budgetOnly = message.match(/\b(?:under|within|budget(?:\s+of)?|max)\s*₹?\s*([\d,]+)\b/i);
    if (!budgetOnly) return existing;
    const nextBudget = Number(budgetOnly[1].replace(/,/g, ""));
    if (!Number.isFinite(nextBudget) || nextBudget < 50) return existing;
    return { ...existing, maxBudget: Math.round(nextBudget) };
  }

  const groupSize = groupMatch ? parseCountToken(groupMatch[1]) : (existing?.groupSize ?? null);

  // Budget
  const budgetMatch = message.match(
    /\b(?:under|within|below|up to|upto|budget(?:\s+of|\s+is)?|max)\s*₹?\s*([\d,]+)\b/i,
  );
  let maxBudget = existing?.maxBudget ?? null;
  if (budgetMatch) {
    const parsed = Number(budgetMatch[1].replace(/,/g, ""));
    if (Number.isFinite(parsed) && parsed >= 50) maxBudget = Math.round(parsed);
  }

  // Diet mix
  const dietMix: GroupDietMix = existing
    ? { ...existing.dietMix }
    : { veg: 0, jain: 0, eggetarian: 0, nonveg: 0 };

  const countRe =
    /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:is\s+|are\s+)?(vegetarian|veg|jain|eggetarian|non[\s-]?vegetarian|non[\s-]?veg)\b/gi;
  let m: RegExpExecArray | null;
  let sawAnyDiet = false;
  while ((m = countRe.exec(message)) !== null) {
    const cnt = parseCountToken(m[1]) ?? 0;
    const kind = m[2].toLowerCase().replace(/[\s-]/g, "");
    if (cnt === 0) continue;
    sawAnyDiet = true;
    if (kind === "veg" || kind === "vegetarian") dietMix.veg = cnt;
    else if (kind === "jain") dietMix.jain = cnt;
    else if (kind === "eggetarian") dietMix.eggetarian = cnt;
    else if (kind === "nonveg" || kind === "nonvegetarian") dietMix.nonveg = cnt;
  }

  if (!sawAnyDiet && /\bjain\b/i.test(lower) && !existing) {
    dietMix.jain = groupSize ?? 1;
  }
  if (!sawAnyDiet && /\bstrictly\s+veg(?:etarian)?\b/i.test(lower)) {
    dietMix.veg = groupSize ?? 1;
  }

  // Allergens mentioned alongside allergy/avoid/no/free phrasing
  const excludedSet = new Set<string>(existing?.excludedAllergens ?? []);
  const allergyContext = /\b(allerg(?:y|ic)|no\s+|without\s+|avoid\s+|[a-z_-]+-free)\b/i.test(lower);
  if (allergyContext) {
    for (const pat of KNOWN_ALLERGEN_PATTERNS) {
      if (pat.re.test(message)) {
        // Only add "egg" as allergen when explicitly framed as allergy/avoid/no egg
        if (
          pat.canonical === "egg" &&
          !/\b(egg(?:s)?\s+allerg|allergic\s+to\s+egg|no\s+egg|egg-free|avoid\s+egg)\b/i.test(
            message,
          )
        ) {
          continue;
        }
        excludedSet.add(normalizeAllergen(pat.canonical));
      }
    }
  }

  const hasNonVegOrEgg = dietMix.nonveg > 0 || dietMix.eggetarian > 0;
  const hasVegOrJain = dietMix.veg > 0 || dietMix.jain > 0;
  const strictJainOnly =
    dietMix.jain > 0 &&
    dietMix.veg === 0 &&
    !hasNonVegOrEgg &&
    (groupSize === null || dietMix.jain >= groupSize);
  const strictVegOnly = hasVegOrJain && !hasNonVegOrEgg;

  return {
    active: true,
    groupSize,
    maxBudget,
    excludedAllergens: [...excludedSet].sort(),
    dietMix,
    strictVegOnly,
    strictJainOnly,
    minJainQuantity: dietMix.jain,
    sourceTurn: turn,
  };
}

export interface GroupViolation {
  code:
    | "GROUP_ALLERGEN_VIOLATION"
    | "GROUP_DIET_VIOLATION"
    | "GROUP_BUDGET_EXCEEDED"
    | "GROUP_JAIN_OPTION_REQUIRED";
  message: string;
}

/**
 * Validates an add_to_cart attempt against active server-side group constraints.
 * Runs BEFORE calling MCP add_to_cart so injections or LLM mistakes cannot bypass it.
 */
export async function validateGroupAddToCart(
  prisma: PrismaClient,
  userId: string,
  constraints: GroupConstraints,
  args: { dish_id?: string; quantity?: number; mode?: string; remove_dish_id?: string },
): Promise<GroupViolation | null> {
  const dishId = typeof args.dish_id === "string" ? args.dish_id : null;
  if (!dishId) return null;
  const qty = typeof args.quantity === "number" ? args.quantity : 1;
  // Removing an item is always allowed
  if (qty <= 0) return null;

  const dish = await prisma.dish.findUnique({
    where: { id: dishId },
    select: {
      id: true,
      name: true,
      price: true,
      vegType: true,
      jainFriendly: true,
      allergens: true,
    },
  });
  if (!dish) return null; // Let MCP return standard NOT_FOUND

  // 1. Group allergen hard block (union of all group-excluded allergens)
  const dishAllergens = dish.allergens.map(normalizeAllergen);
  const hitAllergen = constraints.excludedAllergens.find((a) =>
    dishAllergens.includes(normalizeAllergen(a)),
  );
  if (hitAllergen) {
    return {
      code: "GROUP_ALLERGEN_VIOLATION",
      message: `Blocked by group allergen rule: "${dish.name}" (${dish.id}) contains listed allergen "${hitAllergen}".`,
    };
  }

  // 2. Group strict diet hard block
  if (constraints.strictJainOnly && !dish.jainFriendly) {
    return {
      code: "GROUP_DIET_VIOLATION",
      message: `Blocked by group Jain rule: "${dish.name}" (${dish.id}) is not marked Jain-friendly.`,
    };
  }
  if (constraints.strictVegOnly && dish.vegType !== "veg") {
    return {
      code: "GROUP_DIET_VIOLATION",
      message: `Blocked by group vegetarian rule: "${dish.name}" (${dish.id}) is "${dish.vegType}", not vegetarian.`,
    };
  }

  // 3. Group total budget hard block (projected cart total)
  if (constraints.maxBudget !== null) {
    const cart = await prisma.cart.findUnique({
      where: { userId },
      include: { items: { include: { dish: { select: { id: true, price: true } } } } },
    });
    let projected = 0;
    let foundTarget = false;
    for (const item of cart?.items ?? []) {
      if (args.remove_dish_id && item.dish.id === args.remove_dish_id) continue;
      if (item.dish.id === dish.id) {
        foundTarget = true;
        const nextQty = args.mode === "set" ? qty : item.quantity + qty;
        projected += item.dish.price * nextQty;
      } else {
        projected += item.dish.price * item.quantity;
      }
    }
    if (!foundTarget) {
      projected += dish.price * qty;
    }
    if (projected > constraints.maxBudget) {
      return {
        code: "GROUP_BUDGET_EXCEEDED",
        message: `Blocked by group budget rule: projected cart total ₹${projected} exceeds the group limit of ₹${constraints.maxBudget}.`,
      };
    }
  }

  return null;
}

/**
 * Validates the FULL cart against active group constraints before preview_order / place_order.
 */
export async function validateGroupCartForOrder(
  prisma: PrismaClient,
  userId: string,
  constraints: GroupConstraints,
): Promise<GroupViolation | null> {
  const cart = await prisma.cart.findUnique({
    where: { userId },
    include: {
      items: {
        include: {
          dish: {
            select: {
              id: true,
              name: true,
              price: true,
              vegType: true,
              jainFriendly: true,
              allergens: true,
            },
          },
        },
      },
    },
  });
  if (!cart || cart.items.length === 0) return null;

  let total = 0;
  let jainQty = 0;
  for (const item of cart.items) {
    total += item.dish.price * item.quantity;
    if (item.dish.jainFriendly) jainQty += item.quantity;

    const dishAllergens = item.dish.allergens.map(normalizeAllergen);
    const hitAllergen = constraints.excludedAllergens.find((a) =>
      dishAllergens.includes(normalizeAllergen(a)),
    );
    if (hitAllergen) {
      return {
        code: "GROUP_ALLERGEN_VIOLATION",
        message: `Cannot preview/place order: "${item.dish.name}" (${item.dish.id}) contains group-excluded allergen "${hitAllergen}".`,
      };
    }
    if (constraints.strictJainOnly && !item.dish.jainFriendly) {
      return {
        code: "GROUP_DIET_VIOLATION",
        message: `Cannot preview/place order: "${item.dish.name}" is not Jain-friendly.`,
      };
    }
    if (constraints.strictVegOnly && item.dish.vegType !== "veg") {
      return {
        code: "GROUP_DIET_VIOLATION",
        message: `Cannot preview/place order: "${item.dish.name}" is "${item.dish.vegType}" (group requires vegetarian).`,
      };
    }
  }

  if (constraints.maxBudget !== null && total > constraints.maxBudget) {
    return {
      code: "GROUP_BUDGET_EXCEEDED",
      message: `Cannot preview/place order: cart total ₹${total} exceeds the group budget of ₹${constraints.maxBudget}.`,
    };
  }

  if (constraints.minJainQuantity > 0 && jainQty < constraints.minJainQuantity) {
    return {
      code: "GROUP_JAIN_OPTION_REQUIRED",
      message: `Group includes ${constraints.minJainQuantity} Jain guest(s), but your cart currently has only ${jainQty} Jain-friendly item(s). Please add a Jain-friendly dish before previewing.`,
    };
  }

  return null;
}

export function formatGroupConstraintsSummary(c: GroupConstraints): string {
  const parts: string[] = [];
  if (c.groupSize) parts.push(`size=${c.groupSize}`);
  if (c.maxBudget !== null) parts.push(`max_budget=₹${c.maxBudget}`);
  if (c.strictJainOnly) parts.push("all_dishes=jain_friendly");
  else if (c.strictVegOnly) parts.push("all_dishes=veg");
  if (c.minJainQuantity > 0) parts.push(`min_jain_qty=${c.minJainQuantity}`);
  if (c.excludedAllergens.length > 0) {
    parts.push(`exclude_allergens=[${c.excludedAllergens.join(",")}]`);
  }
  return parts.join(", ");
}

/**
 * Loads the authenticated user's most recently updated active group constraints from PostgreSQL.
 * Used across REST, MCP, and Agent so direct cart/order calls cannot bypass active group rules.
 */
export async function getActiveGroupConstraints(
  db: DbClient,
  userId: string,
): Promise<{ conversationId: string; constraints: GroupConstraints } | null> {
  const row = await db.conversation.findFirst({
    where: {
      userId,
      NOT: { groupConstraintsJson: { equals: Prisma.DbNull } },
    },
    orderBy: { updatedAt: "desc" },
    select: { id: true, groupConstraintsJson: true },
  });
  if (!row || !row.groupConstraintsJson || typeof row.groupConstraintsJson !== "object") {
    return null;
  }
  const gc = row.groupConstraintsJson as unknown as GroupConstraints;
  if (!gc.active) return null;
  return { conversationId: row.id, constraints: gc };
}

/**
 * Explicitly resets active group constraints for a user (or a single owned conversation)
 * WITHOUT ever relaxing account-level dietary or allergen restrictions.
 */
export async function clearActiveGroupConstraints(
  db: DbClient,
  userId: string,
  conversationId?: string,
): Promise<number> {
  const res = await db.conversation.updateMany({
    where: {
      userId,
      ...(conversationId ? { id: conversationId } : {}),
      NOT: { groupConstraintsJson: { equals: Prisma.DbNull } },
    },
    data: { groupConstraintsJson: Prisma.DbNull },
  });
  return res.count;
}

/**
 * Shared guard called by CartService (REST + MCP + Frontend) on add/update cart items.
 * Throws structured AppError(403/409) when active group rules would be violated.
 */
export async function assertActiveGroupAllowsCartMutation(
  db: DbClient,
  userId: string,
  args: { dish_id: string; quantity: number; mode?: "add" | "set"; remove_dish_id?: string },
): Promise<void> {
  const active = await getActiveGroupConstraints(db, userId);
  if (!active) return;
  const violation = await validateGroupAddToCart(
    db as PrismaClient,
    userId,
    active.constraints,
    args,
  );
  if (violation) {
    const status = violation.code === "GROUP_BUDGET_EXCEEDED" ? 409 : 403;
    throw new AppError(status, violation.code, violation.message, {
      conversation_id: active.conversationId,
    });
  }
}

/**
 * Shared guard called by OrderService (REST + MCP + Agent) inside preview_order & place_order.
 */
export async function assertActiveGroupAllowsOrder(
  db: DbClient,
  userId: string,
): Promise<void> {
  const active = await getActiveGroupConstraints(db, userId);
  if (!active) return;
  const violation = await validateGroupCartForOrder(
    db as PrismaClient,
    userId,
    active.constraints,
  );
  if (violation) {
    const status =
      violation.code === "GROUP_BUDGET_EXCEEDED" || violation.code === "GROUP_JAIN_OPTION_REQUIRED"
        ? 409
        : 403;
    throw new AppError(status, violation.code, violation.message, {
      conversation_id: active.conversationId,
    });
  }
}
