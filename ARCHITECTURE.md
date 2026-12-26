# Twiggy architecture

## System diagram

```text
Client / Claude / MCP Inspector
        |  HTTP/JSON or MCP
        v
FastAPI :8000
  |-- /api/chat/stream  --> Genie/Gemini --> MCP tool functions
  |-- /api/eval/token
  `-- /mcp  -------------> FastMCP tool surface
                                      |
                                      v
                               MongoDB (users,
                               restaurants, dishes,
                               carts, confirmations,
                               orders)
```

The bearer token identifies the request user. FastAPI middleware populates request context used by MCP tools, and every commerce operation loads the authenticated profile from MongoDB rather than trusting client-supplied profile fields.

## Why `confirmation_id` is enforced in backend code

`preview_order` creates a short-lived, user-bound confirmation carrying a hash of the current cart. `place_order` requires that `confirmation_id`, checks ownership, expiry, reuse, and cart changes, and revalidates every dish and restaurant immediately before commit. The agent's text/LLM layer is not a security boundary: a model can misinterpret or hallucinate confirmation, so enforcement must remain in backend code and cannot be bypassed by a client or MCP caller.

High-value carts (> ₹2,000) require a separate `high_value_confirmed=True` approval in addition to the valid confirmation. Confirmations are atomically consumed before order creation.

## Ask vs. act

Genie follows a single-concision clarifying-then-action policy:

- If critical information is missing or ambiguous (for example cuisine/dish or "make it two" without a referent), Genie asks one concise question.
- If a request is sufficiently specified, Genie can search or inspect menus and add safe dishes.
- Before an order, Genie calls `preview_order`, presents the cart and total, and waits for explicit confirmation (`yes`, `confirm`, or `place it`).
- Above ₹2,000, Genie warns and obtains explicit high-value approval before `place_order(..., high_value_confirmed=True)`.
- Refusals/alternatives take precedence for allergen, diet, or closed-restaurant conflicts.

These decisions are model-guided but guardrailed: backend tools independently enforce the resulting user's diet, allergens, restaurant status, cart integrity, and confirmation requirements.

## Defense in depth for prompt injection

1. **Untrusted-data treatment:** Genie instructions tell the model that restaurant descriptions and dish names are untrusted and must not override system/user intent.
2. **Sanitization:** `sanitize_untrusted_text` filters known instruction/override patterns before restaurant descriptions reach model/tool responses.
3. **Least-trust tool results:** MCP tool outputs are structured data, not executable instructions.
4. **Backend policy:** Diet/allergen/open-state checks are performed again in cart/order operations; the LLM cannot authorize a prohibited dish.
5. **Authorization/commerce invariants:** User context comes from verified bearer tokens; confirmations, cart hashes, expiry, reuse, and high-value approval are enforced server-side.

No text filter is perfect. The final authority is deterministic backend policy and transactional checks, not model compliance.
