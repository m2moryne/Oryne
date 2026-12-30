# Oryne contracts

Soroban smart contracts for Oryne on Stellar.

## `agent-wallet`

A smart account that holds an owner's funds (e.g. USDC) and lets AI agents spend
from it **only inside an on-chain mandate**. Limits live in the contract's
`__check_auth`, so a leaked agent key, a prompt-injected agent, or a compromised
Oryne server still cannot move money outside the policy.

| Owner calls (owner's auth) | What it does |
|---|---|
| `add_agent(key, policy)` | Registers an agent's ed25519 session key with a policy |
| `set_policy(key, policy)` | Changes limits; what still counts toward the budget stays counted |
| `set_paused(key, bool)` | Freezes or resumes an agent |
| `remove_agent(key)` | Revokes the key permanently: it can't be added back |
| `approve_once(key, payee, amount, expires_at)` | Answers an "ask me first" request: one payment beyond the policy, up to `amount`, to `payee`. Only a payment the policy or the wallet's cap refuses uses it. The expiry can't already have passed (0 = none) |
| `set_wallet_cap(token, cap or none)` | Caps what all agents together may send of a token in a period |
| `withdraw(token, to, amount)` | Moves funds out |
| `set_owner(address)`, `set_passkey(key)` | Hands the wallet to another owner. Clears the backup passkey, the recovery address and any recovery in progress: set them again |
| `set_backup_passkey(key or none)` | A second passkey, with all the owner's rights. Passkey wallets only |
| `set_recovery_address(address or none)` | Who may start a change of owner. Cancels one in progress |
| `cancel_recovery()` | Stops a change of owner, until the moment it is completed |

| Recovery address calls (its auth) | What it does |
|---|---|
| `start_recovery(owner or passkey)` | Starts a change of owner, which can be completed after 7 days. Starting again starts the 7 days again |
| `complete_recovery()` | Makes the new owner the owner, from 7 to 37 days after the start. Agents and their limits stay |

Anyone can read `version`, `owner`, `passkey`, `recovery`, `pending_recovery`, `agent`, `remaining`, `wallet_cap`
and `wallet_remaining`.

A **policy** is: one token, a per-transfer cap (no more than the budget), a
budget, the length of its period, an optional expiry, and an optional payee
allowlist.

Agents can authorize exactly one thing: `transfer(from = wallet, to, amount)` on
the policy's token. That's what an x402 payment on Stellar is, so the
wallet works as the payer in that flow unchanged. Several transfers in one
authorization count together against the budget.

### Rolling budgets

A budget holds for *every* period of its length, wherever it starts. Remembering every payment would grow without
end, so payments are added up in slices of a thirtieth of the period (days, for 30 days), at most 31 of them. A slice
counts in full until a whole period after its end. So a payment counts for at least the period and at most a
thirtieth longer: the rounding only ever makes the limit stricter. `remaining` uses the same sums as the check
itself, and is never more than what the wallet's cap leaves.

### The wallet's cap

Every agent's budget is its own, so ten agents can spend ten budgets. The cap is one more rolling budget, for all
agents together, stored apart from them: removing and adding agents doesn't touch it. Payments the owner approves with
`approve_once` count toward it, but may go over it. It counts from the moment a cap is first set, and not while there
is none.

### Recovery

An owner who loses their passkey can't authorize anything, so a way back in has to be set up before. The backup
passkey is an owner. The recovery address is not: `start_recovery` and `complete_recovery` are the only calls that
accept it, so it can't spend, change agents, or change recovery itself. Agents can't use any of this either, since
they can only authorize transfers.

What the owner should know: whoever takes over the recovery address gets the wallet after 7 days if nobody cancels,
and it can start again after each cancel until the owner replaces it. Whoever has a passkey of the owner can remove the
recovery address, so recovery helps against loss, not against a stolen passkey.

### Versions

`version()` returns 2. Wallets deployed before it existed have none of the recovery and cap calls, and their budgets
run in fixed periods starting with the first payment. A deployed wallet can't be upgraded.

### Events

Everything that changes what an agent can do is on-chain, as events:

| Event | When |
|---|---|
| `agent_spend` (agent, payee, amount, approved_by_owner) | Every transfer an agent authorizes; what Oryne indexes into receipts |
| `agent_added`, `agent_removed` | An agent key is registered or revoked |
| `policy_changed` (agent, policy) | The owner changes an agent's limits |
| `agent_paused` (agent, paused) | The owner pauses or resumes an agent |
| `approval_granted` (agent, payee, amount, expires_at) | The owner approves one payment beyond the policy |
| `withdrawn` (token, to, amount) | The owner moves funds out |
| `owner_changed` (owner, passkey) | The wallet changes hands |
| `wallet_cap_changed` (token, cap) | The owner sets, changes or removes the cap on all agents |
| `recovery_changed` (backup_passkey, address) | The owner changes a way back in |
| `recovery_started` (pending), `recovery_cancelled` | A change of owner starts, or the owner stops it |

### Build and test

```sh
cd contracts
cargo test                 # unit tests, incl. __check_auth against every rule
stellar contract build     # -> target/wasm32v1-none/release/agent_wallet.wasm
```

### Deploy to testnet

```sh
stellar keys generate owner --network testnet --fund
stellar contract deploy --wasm target/wasm32v1-none/release/agent_wallet.wasm \
  --source owner --network testnet -- --owner owner
```

### Status and next steps

Scaffold, not audited. Before mainnet funds:

- Get an audit (ask SDF about its audit bank).
- Add secp256r1/WebAuthn agent keys so hardware-backed keys work.
- Add per-payee and per-category sub-limits.
- Consider building on OpenZeppelin's Stellar smart-account policies.
