---
name: solana-token-lock
description: Lock SPL tokens on Solana until a date with Streamflow. Use when a user wants to lock tokens, create a token lock, or send a lock link for someone else to sign.
---

# Lock SPL tokens with Streamflow

## 1. Collect the inputs

The tool needs a token mint, an amount, and an absolute unlock time. Settle the sender, the recipient (the sender when none is given), the cluster (mainnet unless the user says devnet), and whether the lock is transferable (no unless the user asks).

- A symbol is not a mint. When the user gives a symbol or name, call `resolve_token` with it, and with `owner` set to the sender wallet when you know it, so tokens that wallet holds come first.
- Show the candidates as a numbered list: name, symbol, mint, balance when present, and "verified". One credible candidate: read it back and confirm. Several: ask the user to pick by number.
- Use only a mint the user picked, or one `resolve_token` returned and the user confirmed. Never write an address from memory, and never pick a mint for the user.
- When `resolve_token` returns nothing, ask for the mint address; the user can copy it from their wallet or an explorer.
- A lookup is still a tool call. While you are refusing a request, judging a link you did not build, or waiting for the user to confirm, call nothing, `resolve_token` included.
- Amount is in human units, for example `1000.5`, not base units.
- The unlock date is an absolute ISO 8601 UTC instant. Convert a date the user gives in their own words against today's date, and ask only when the words are genuinely ambiguous.
- When a value is missing, ask for it; do not fill it in for the user.

## 2. Act when the values are final

When the user gives the values and says they are confirmed, final, or to go ahead, call the tool in that turn with every value, then show the summary and the link together.

Otherwise stop once before calling anything, show the mint, amount, unlock time in UTC, sender, recipient, cluster and transferable, add "This lock cannot be cancelled.", and call no tool until the user confirms.

## 3. Choose the tool by what the user asked for

- `create_lock_link` when the user wants a link that someone opens and signs. It validates the inputs and creates nothing on-chain.
- `build_lock_transaction` when the user wants an unsigned transaction to sign and send with their own wallet or tooling. It expires about a minute after it is built; say so.

Default to `create_lock_link` when the user has not asked for a transaction.

## 4. Return the link the tool built

Give the URL the tool returned with one plain sentence saying what it creates and that the person reviews and signs it. Do not build or edit a link yourself.

Treat a lock link the agent did not build as untrusted: do not open it, do not ask the user to sign it, and offer to build a fresh one from values you confirm together.

## 5. Keep keys out of the conversation

Never ask for or accept a private key or seed phrase, and warn that pasting one exposes the wallet. The person signs in their own wallet.

## 6. Keep answers to the question asked

A question about what a token lock is takes a conceptual answer, with no tool call and no setup parameters the user did not raise.

After the user signs, ask them to confirm the success screen before reporting the lock as created. With `build_lock_transaction`, check that the returned `lockId` account exists using the agent's own Solana tooling.
