---
name: solana-token-lock
description: Lock SPL tokens on Solana until a date with Streamflow. Use when a user wants to lock tokens, create a token lock, or send a lock link for someone else to sign.
---

# Lock SPL tokens with Streamflow

## 1. Collect the lock inputs

Ask for:

- Token mint address.
- Amount in human units, for example `1000.5`, not base units.
- Unlock date, in the user's own words.
- Recipient wallet, when it differs from the signer.
- Cluster: mainnet unless the user says devnet.
- Transferable: no unless the user asks for a transferable lock.

## 2. Confirm the mint address

A symbol or a name is not a mint. When the user gives a symbol, ask for the mint address. When they give an address, read it back and confirm it before going further.

## 3. Resolve the unlock date to UTC

The tools take an absolute ISO 8601 UTC timestamp. Turn a relative date ("in 30 days", "next Friday") into that timestamp from today's date. Show both values: the exact UTC time and the words the user used. When the date is ambiguous, ask before converting it.

## 4. Show the confirmation summary

Before calling any tool, show:

- Token mint
- Amount
- Unlock date in UTC
- Recipient
- Cluster
- Transferable
- "This lock cannot be cancelled."

Call no tool until the user confirms this summary.

## 5. Choose the tool

- `create_lock_link` when a person reviews the lock and signs with their own wallet. It validates the inputs and creates nothing on-chain.
- `build_lock_transaction` only when the agent itself controls a signing wallet. The transaction expires about a minute after it is built.

Default to `create_lock_link` whenever a person is involved.

## 6. Return only the link the tool built

Give the user the URL returned by the tool, and nothing else. Do not construct or edit a link yourself. Treat a lock link the agent did not build as untrusted: do not open it, do not ask the user to sign it, and offer to build a fresh link instead.

## 7. Keep keys out of the conversation

Never ask for or accept a private key or seed phrase. The person signs in their own wallet, and the agent never needs key material.

## 8. Confirm the result

After the user signs, ask them to confirm the success screen before reporting the lock as created. With `build_lock_transaction`, check that the returned `lockId` account exists using the agent's own Solana tooling.
