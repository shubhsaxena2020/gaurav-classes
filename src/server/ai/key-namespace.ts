/**
 * The idempotency-key namespace of payments the assistant records ("ai-<card id>"). A leaf module so both the payment code and the assistant can use it.
 * The manual payment form's keys may not start with it (clientPaymentKey in server/fees.ts), so a key in this namespace can only have been written by a card.
 */
export const AI_KEY_PREFIX = "ai-";
export const assistantPaymentKey = (cardId: string) => `${AI_KEY_PREFIX}${cardId}`;
