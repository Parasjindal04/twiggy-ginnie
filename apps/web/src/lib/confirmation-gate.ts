export interface PendingConfirmationState {
  confirmationId: string;
  total: number;
  requiresHighValueConfirm: boolean;
  /** Number of distinct new user messages explicitly saying "yes" since preview was shown. */
  yesCount: number;
}

export interface PlaceOrderGateDecision {
  allowed: boolean;
  code?:
    | 'USER_CONFIRMATION_REQUIRED'
    | 'PREVIEW_BEFORE_ORDER_REQUIRED'
    | 'CONFIRMATION_CANCELLED_BY_CART_CHANGE'
    | 'CONFIRMATION_ID_MISMATCH'
    | 'HIGH_VALUE_SECOND_CONFIRM_REQUIRED';
  message?: string;
}

const NEGATIVE_OR_EDIT_PATTERNS =
  /\b(no|nope|nah|cancel|stop|wait|don't|dont|never|not yet|hold on|maybe|change|swap|replace|remove|add|instead|make it|actually|but|except)\b/i;

const EXPLICIT_YES_PATTERN =
  /^\s*(?:yes+|yep+|yeah+|yup|sure|ok(?:ay)?|confirm(?:ed)?(?:\s+(?:the\s+)?order|\s+it)?|go ahead|place\s+(?:it|the order|order)|order it|proceed|do it|sounds good|approved?|haan|ha+)(?:[\s!.,]+(?:and\s+)?(?:please|now|thanks?|thank you|go ahead|place\s+(?:it|the order|order)|confirm(?:ed)?(?:\s+(?:the\s+)?order|\s+it)?|order it|proceed))*[\s!.,]*$/i;

/**
 * Returns true ONLY when the latest user message is an unambiguous explicit confirmation
 * ("yes", "yes please", "confirm", "go ahead", "place it", etc.) with no edits or negations.
 */
export function isExplicitYes(text: string): boolean {
  const cleaned = text.trim();
  if (!cleaned || cleaned.length > 80) return false;
  if (NEGATIVE_OR_EDIT_PATTERNS.test(cleaned)) return false;
  return EXPLICIT_YES_PATTERN.test(cleaned);
}

/**
 * Pure code-level confirmation gate enforced before Genie may invoke MCP `place_order`.
 */
export function evaluatePlaceOrderGate(params: {
  latestUserMessage: string;
  pending: PendingConfirmationState | null;
  requestedConfirmationId: string;
  previewCalledThisTurn: boolean;
  cartChangedThisTurn: boolean;
  confirmHighValue: boolean;
}): PlaceOrderGateDecision {
  const {
    latestUserMessage,
    pending,
    requestedConfirmationId,
    previewCalledThisTurn,
    cartChangedThisTurn,
    confirmHighValue,
  } = params;

  if (cartChangedThisTurn) {
    return {
      allowed: false,
      code: 'CONFIRMATION_CANCELLED_BY_CART_CHANGE',
      message:
        'Blocked in code: the cart was modified in this turn, which cancels the previous confirmation. Call preview_order to show the updated summary and wait for a new user message saying yes.',
    };
  }

  if (previewCalledThisTurn) {
    return {
      allowed: false,
      code: 'PREVIEW_BEFORE_ORDER_REQUIRED',
      message:
        'Blocked in code: preview_order was called in this same turn. Show the preview to the user and wait for a NEW user message explicitly saying yes before calling place_order.',
    };
  }

  if (!pending) {
    return {
      allowed: false,
      code: 'PREVIEW_BEFORE_ORDER_REQUIRED',
      message:
        'Blocked in code: no active preview confirmation exists. Call preview_order first and wait for a new user message saying yes.',
    };
  }

  if (!isExplicitYes(latestUserMessage)) {
    return {
      allowed: false,
      code: 'USER_CONFIRMATION_REQUIRED',
      message:
        'Blocked in code: the latest user message is not an explicit confirmation ("yes"). Ask the user to confirm the preview before placing the order.',
    };
  }

  if (requestedConfirmationId !== pending.confirmationId) {
    return {
      allowed: false,
      code: 'CONFIRMATION_ID_MISMATCH',
      message:
        'Blocked in code: confirmation_id does not match the active preview shown to the user. Call preview_order again if needed.',
    };
  }

  // Latest message IS an explicit yes; count it alongside prior distinct yes messages for this preview.
  const effectiveYesCount = pending.yesCount + 1;
  if (pending.requiresHighValueConfirm && (effectiveYesCount < 2 || !confirmHighValue)) {
    return {
      allowed: false,
      code: 'HIGH_VALUE_SECOND_CONFIRM_REQUIRED',
      message: `Blocked in code: order total is ₹${pending.total} (above ₹2,000). Ask the user for a SECOND explicit "yes" confirming the high-value total before calling place_order with confirm_high_value: true.`,
    };
  }

  return { allowed: true };
}
