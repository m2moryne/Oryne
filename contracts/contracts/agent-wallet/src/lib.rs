//! Oryne agent wallet.
//!
//! A Soroban smart account that holds funds for one owner and lets AI agents
//! spend from it, but only inside a mandate the owner sets. The limits are
//! enforced here, in `__check_auth`, not in Oryne's servers: an agent key that
//! leaks, or an agent that is prompt-injected, still cannot move more than its
//! policy allows, and neither can Oryne.
//!
//! How a payment works:
//! 1. The agent builds a token `transfer(from = this wallet, to, amount)` call,
//!    for example to answer an x402 `402 Payment Required` response.
//! 2. It signs the Soroban authorization payload with its ed25519 session key.
//! 3. The network calls this contract's `__check_auth`, which verifies the
//!    signature and checks the transfer against the agent's policy.
//!
//! The owner manages agents and withdraws funds through ordinary contract
//! calls that require the owner's authorization. The owner is either:
//! - any Stellar address (a G-account such as Freighter, a multisig, another
//!   contract), which authorizes the usual way; or
//! - a passkey (WebAuthn, secp256r1) stored in this wallet. The wallet is then
//!   its own owner and `__check_auth` verifies the passkey signature, so no
//!   browser extension or seed phrase is needed and fees can be sponsored.
//!
//! Losing the passkey doesn't have to mean losing the wallet. The owner can add:
//! - a backup passkey, on another device. It is the owner just as the first one
//!   is, so it works at once; and
//! - a recovery address. It can hand the wallet to a new owner, 7 days after it
//!   starts to, and nothing else. The owner can cancel in that time.

#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractevent, contractimpl, contracttype,
    crypto::Hash,
    symbol_short, token, Address, Bytes, BytesN, Env, MuxedAddress, TryFromVal, Vec,
};

/// Longest WebAuthn clientDataJSON accepted. Real ones are around 150-250 bytes.
const MAX_CLIENT_DATA: usize = 1024;

/// About 30 days of ledgers at 5 seconds each.
const TTL_EXTEND_TO: u32 = 518_400;
const TTL_THRESHOLD: u32 = TTL_EXTEND_TO - 17_280;

/// How finely spending is remembered: a budget period is kept as this many
/// slices, so 30 days are remembered day by day.
const SLICES: u64 = 30;
/// Most slices ever stored: a full period, plus the one it starts in.
const MAX_SLICES: u32 = SLICES as u32 + 1;

/// How long the owner has to cancel after the recovery address starts to hand
/// the wallet to a new owner: 7 days.
pub const RECOVERY_DELAY: u64 = 7 * 86_400;
/// How long the recovery can then be completed: 30 days. After that it must be
/// started again, so one the owner forgot about can't be used years later.
pub const RECOVERY_WINDOW: u64 = 30 * 86_400;

/// What an agent may do with the wallet's money.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    /// The one asset the agent may spend, e.g. the USDC Stellar Asset Contract.
    pub token: Address,
    /// Most the agent may send in a single transfer, in the token's base units.
    pub per_tx: i128,
    /// Most the agent may send in any period of `window_secs`.
    pub budget: i128,
    /// Length of the budget period in seconds (e.g. 2_592_000 for 30 days). It
    /// is rolling: at every moment, it is the time leading up to that moment.
    pub window_secs: u64,
    /// Ledger timestamp after which the agent can no longer spend. 0 = never.
    pub expires_at: u64,
    /// Payees the agent may pay. Empty means any payee.
    pub payees: Vec<Address>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Agent {
    pub policy: Policy,
    pub paused: bool,
}

/// Money sent during one slice of time.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Slice {
    /// When the slice ends. Every payment in it was made before this moment.
    pub end: u64,
    pub amount: i128,
}

/// The owner's cap on what all agents together may send, for one token.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WalletCap {
    /// Most all agents together may send in any period of `window_secs`.
    pub budget: i128,
    pub window_secs: u64,
}

/// A change of owner the recovery address has started.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingRecovery {
    /// Exactly one of the two, as in the constructor.
    pub new_owner: Option<Address>,
    pub new_passkey: Option<BytesN<65>>,
    /// Ledger timestamp from which it can be completed.
    pub ready_at: u64,
}

/// The ways back into the wallet the owner has set up.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Recovery {
    pub backup_passkey: Option<BytesN<65>>,
    pub address: Option<Address>,
}

/// A one-off approval from the owner for a payment the policy would refuse,
/// such as one over the per-transfer limit, or one over the wallet's cap. Used
/// up by the first matching transfer to `payee` of at most `amount`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Allowance {
    pub amount: i128,
    pub expires_at: u64,
}

/// The signature an agent attaches to an authorization entry.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentSignature {
    pub public_key: BytesN<32>,
    pub signature: BytesN<64>,
}

/// A passkey (WebAuthn) assertion, as the browser returns it, with the
/// signature converted from DER to 64-byte r||s with a low S.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PasskeySignature {
    pub authenticator_data: Bytes,
    pub client_data_json: Bytes,
    pub signature: BytesN<64>,
}

/// What can sign for this wallet: an agent (limited by its policy), or the
/// owner's passkey or backup passkey (anything).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Signature {
    Agent(AgentSignature),
    Passkey(PasskeySignature),
    Backup(PasskeySignature),
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Owner,
    /// Uncompressed secp256r1 public key, when a passkey owns the wallet.
    Passkey,
    Agent(BytesN<32>),
    Spend(BytesN<32>),
    Allowance(BytesN<32>, Address),
    /// An agent key that was removed. It can't be added again, so nothing
    /// left behind for it, such as an unused approval, can come back.
    Removed(BytesN<32>),
    /// The owner's second passkey, if a passkey owns the wallet.
    BackupPasskey,
    /// The address that may start a change of owner.
    RecoveryAddress,
    PendingRecovery,
    /// The cap on all agents together, by token.
    Cap(Address),
    /// What all agents together have sent, by token. Kept apart from the
    /// agents, so removing one or adding another changes nothing here.
    CapSpend(Address),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    UnknownAgent = 1,
    AgentPaused = 2,
    AgentExpired = 3,
    /// Agents may only authorize token transfers, nothing else.
    NotATransfer = 4,
    WrongToken = 5,
    PayeeNotAllowed = 6,
    OverPerTxLimit = 7,
    OverBudget = 8,
    InvalidAmount = 9,
    AgentExists = 10,
    InvalidPolicy = 11,
    /// A passkey signature, but this wallet has no passkey owner.
    NoPasskey = 12,
    /// The passkey assertion is malformed or not for this payload.
    InvalidPasskeySignature = 13,
    /// An approval that would already have expired.
    InvalidExpiry = 14,
    /// This agent key was removed and can't be added again.
    AgentRemoved = 15,
    /// Over the owner's cap on what all agents together may send.
    OverWalletCap = 16,
    /// This wallet has no recovery address.
    NoRecoveryAddress = 17,
    /// No change of owner has been started.
    NoPendingRecovery = 18,
    /// The owner still has time to cancel.
    RecoveryNotReady = 19,
    /// Not completed in time; it has to be started again.
    RecoveryExpired = 20,
    /// An owner, passkey or recovery address that could never work, or would
    /// lock the wallet.
    InvalidOwner = 21,
}

#[contractevent(topics = ["agent_added"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentAdded {
    #[topic]
    pub agent: BytesN<32>,
    pub policy: Policy,
}

#[contractevent(topics = ["agent_removed"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentRemoved {
    #[topic]
    pub agent: BytesN<32>,
}

#[contractevent(topics = ["policy_changed"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyChanged {
    #[topic]
    pub agent: BytesN<32>,
    pub policy: Policy,
}

#[contractevent(topics = ["agent_paused"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PausedChanged {
    #[topic]
    pub agent: BytesN<32>,
    pub paused: bool,
}

/// The owner approved one payment beyond the agent's policy.
#[contractevent(topics = ["approval_granted"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ApprovalGranted {
    #[topic]
    pub agent: BytesN<32>,
    #[topic]
    pub payee: Address,
    pub amount: i128,
    pub expires_at: u64,
}

/// The wallet changed hands: a new owner address, or a passkey (the wallet then owns itself).
#[contractevent(topics = ["owner_changed"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OwnerChanged {
    pub owner: Address,
    pub passkey: Option<BytesN<65>>,
}

#[contractevent(topics = ["withdrawn"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Withdrawn {
    #[topic]
    pub token: Address,
    #[topic]
    pub to: Address,
    pub amount: i128,
}

/// The owner set, changed or removed the cap on all agents together.
#[contractevent(topics = ["wallet_cap_changed"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WalletCapChanged {
    #[topic]
    pub token: Address,
    pub cap: Option<WalletCap>,
}

/// The owner changed a way back into the wallet.
#[contractevent(topics = ["recovery_changed"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RecoveryChanged {
    pub backup_passkey: Option<BytesN<65>>,
    pub address: Option<Address>,
}

/// The recovery address started to hand the wallet to a new owner. The current
/// owner can cancel until `ready_at`, and after it until it is completed.
#[contractevent(topics = ["recovery_started"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RecoveryStarted {
    pub pending: PendingRecovery,
}

#[contractevent(topics = ["recovery_cancelled"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RecoveryCancelled {}

/// Emitted for every transfer an agent authorizes, so each payment can be
/// traced back to the mandate that allowed it.
#[contractevent(topics = ["agent_spend"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentSpend {
    #[topic]
    pub agent: BytesN<32>,
    #[topic]
    pub payee: Address,
    pub amount: i128,
    /// True when an owner approval, not the policy, covered this payment.
    pub approved_by_owner: bool,
}

#[contract]
pub struct AgentWallet;

#[contractimpl]
impl AgentWallet {
    /// Pass exactly one of `owner` (an address that will authorize owner
    /// calls) or `passkey` (an uncompressed secp256r1 key; the wallet then
    /// owns itself and checks the passkey in `__check_auth`).
    pub fn __constructor(env: Env, owner: Option<Address>, passkey: Option<BytesN<65>>) {
        if become_owner(&env, owner, passkey).is_err() {
            panic!("pass exactly one of owner or passkey");
        }
    }

    /// Which version of this contract the wallet runs. Wallets from before
    /// recovery, the wallet cap and rolling budgets don't have this function.
    pub fn version(_env: Env) -> u32 {
        2
    }

    /// The owner's passkey, if a passkey owns this wallet.
    pub fn passkey(env: Env) -> Option<BytesN<65>> {
        env.storage().instance().get(&DataKey::Passkey)
    }

    /// Moves ownership to a passkey, e.g. to a new device. Like every change
    /// of owner, it clears the backup passkey, the recovery address and any
    /// recovery in progress: nothing the wallet's last owner set up can open
    /// it afterwards. Set them again.
    pub fn set_passkey(env: Env, passkey: BytesN<65>) -> Result<(), Error> {
        require_owner(&env);
        become_owner(&env, None, Some(passkey.clone()))?;
        OwnerChanged { owner: env.current_contract_address(), passkey: Some(passkey) }.publish(&env);
        Ok(())
    }

    pub fn owner(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Owner).unwrap()
    }

    /// Hands the wallet to another address. Removes any passkey owner, and
    /// everything `set_passkey` clears.
    pub fn set_owner(env: Env, new_owner: Address) -> Result<(), Error> {
        require_owner(&env);
        become_owner(&env, Some(new_owner.clone()), None)?;
        OwnerChanged { owner: new_owner, passkey: None }.publish(&env);
        Ok(())
    }

    // ------------------------------------------------------------ recovery

    /// Adds, replaces or (with none) removes the owner's backup passkey. It can
    /// do everything the first one can, at once, so it belongs on another of the
    /// owner's own devices. Only for a wallet that a passkey owns.
    pub fn set_backup_passkey(env: Env, passkey: Option<BytesN<65>>) -> Result<(), Error> {
        require_owner(&env);
        let store = env.storage().instance();
        let owner_passkey: BytesN<65> = store.get(&DataKey::Passkey).ok_or(Error::NoPasskey)?;
        match passkey {
            Some(passkey) => {
                if !is_public_key(&passkey) || passkey == owner_passkey {
                    return Err(Error::InvalidOwner);
                }
                store.set(&DataKey::BackupPasskey, &passkey);
            }
            None => store.remove(&DataKey::BackupPasskey),
        }
        recovery_changed(&env);
        Ok(())
    }

    /// Sets, replaces or (with none) removes the recovery address. A recovery
    /// the previous address had started is cancelled.
    pub fn set_recovery_address(env: Env, address: Option<Address>) -> Result<(), Error> {
        require_owner(&env);
        let store = env.storage().instance();
        match address {
            Some(address) => {
                // The wallet itself would leave its own keys as the way back in.
                if address == env.current_contract_address() || address == Self::owner(env.clone()) {
                    return Err(Error::InvalidOwner);
                }
                store.set(&DataKey::RecoveryAddress, &address);
            }
            None => store.remove(&DataKey::RecoveryAddress),
        }
        store.remove(&DataKey::PendingRecovery);
        recovery_changed(&env);
        Ok(())
    }

    /// The ways back into the wallet the owner has set up.
    pub fn recovery(env: Env) -> Recovery {
        let store = env.storage().instance();
        Recovery {
            backup_passkey: store.get(&DataKey::BackupPasskey),
            address: store.get(&DataKey::RecoveryAddress),
        }
    }

    /// The change of owner the recovery address has started, if any.
    pub fn pending_recovery(env: Env) -> Option<PendingRecovery> {
        env.storage().instance().get(&DataKey::PendingRecovery)
    }

    /// Starts to hand the wallet to a new owner: exactly one of an address or a
    /// passkey. Only the recovery address can, and nothing changes for 7 days,
    /// in which the owner can cancel. Starting again starts the 7 days again.
    pub fn start_recovery(
        env: Env,
        new_owner: Option<Address>,
        new_passkey: Option<BytesN<65>>,
    ) -> Result<(), Error> {
        require_recovery_address(&env)?;
        check_owner(&env, &new_owner, &new_passkey)?;
        let ready_at = env.ledger().timestamp() + RECOVERY_DELAY;
        let pending = PendingRecovery { new_owner, new_passkey, ready_at };
        env.storage().instance().set(&DataKey::PendingRecovery, &pending);
        RecoveryStarted { pending }.publish(&env);
        Ok(())
    }

    /// Stops a recovery in progress. Only the owner can. To stop the same
    /// address from trying again, replace or remove it.
    pub fn cancel_recovery(env: Env) -> Result<(), Error> {
        require_owner(&env);
        let store = env.storage().instance();
        if !store.has(&DataKey::PendingRecovery) {
            return Err(Error::NoPendingRecovery);
        }
        store.remove(&DataKey::PendingRecovery);
        RecoveryCancelled {}.publish(&env);
        Ok(())
    }

    /// Makes the new owner the owner, once the 7 days are over. Only the
    /// recovery address can. The old passkey, backup passkey and recovery
    /// address stop working; agents and their limits stay as they are.
    pub fn complete_recovery(env: Env) -> Result<(), Error> {
        require_recovery_address(&env)?;
        let pending: PendingRecovery =
            env.storage().instance().get(&DataKey::PendingRecovery).ok_or(Error::NoPendingRecovery)?;
        let now = env.ledger().timestamp();
        if now < pending.ready_at {
            return Err(Error::RecoveryNotReady);
        }
        if now >= pending.ready_at + RECOVERY_WINDOW {
            return Err(Error::RecoveryExpired);
        }
        become_owner(&env, pending.new_owner, pending.new_passkey.clone())?;
        OwnerChanged { owner: Self::owner(env.clone()), passkey: pending.new_passkey }.publish(&env);
        Ok(())
    }

    // ------------------------------------------------------------ wallet cap

    /// Sets, changes or (with none) removes the cap on what all agents together
    /// may send of `token`. It counts what they send while a cap is set, and
    /// changing it, or removing or adding agents, keeps that count. What was
    /// sent before the first cap, or while there was none, isn't counted.
    pub fn set_wallet_cap(env: Env, token: Address, cap: Option<WalletCap>) -> Result<(), Error> {
        require_owner(&env);
        let key = DataKey::Cap(token.clone());
        match &cap {
            Some(limit) => {
                if limit.budget <= 0 || limit.window_secs == 0 {
                    return Err(Error::InvalidPolicy);
                }
                env.storage().instance().set(&key, limit);
            }
            None => env.storage().instance().remove(&key),
        }
        WalletCapChanged { token, cap }.publish(&env);
        Ok(())
    }

    pub fn wallet_cap(env: Env, token: Address) -> Option<WalletCap> {
        env.storage().instance().get(&DataKey::Cap(token))
    }

    /// What all agents together can still send of `token` now; none without a cap.
    pub fn wallet_remaining(env: Env, token: Address) -> Option<i128> {
        let cap = Self::wallet_cap(env.clone(), token.clone())?;
        let sent = load_slices(&env, &DataKey::CapSpend(token), cap.window_secs);
        Some((cap.budget - total(&sent)).max(0))
    }

    // ------------------------------------------------------------ agents

    pub fn add_agent(env: Env, agent: BytesN<32>, policy: Policy) -> Result<(), Error> {
        require_owner(&env);
        let key = DataKey::Agent(agent.clone());
        if env.storage().persistent().has(&key) {
            return Err(Error::AgentExists);
        }
        if env.storage().persistent().has(&DataKey::Removed(agent.clone())) {
            return Err(Error::AgentRemoved);
        }
        validate(&policy)?;
        env.storage().persistent().set(&key, &Agent { policy: policy.clone(), paused: false });
        bump(&env, &key);
        AgentAdded { agent, policy }.publish(&env);
        Ok(())
    }

    /// Replaces an agent's policy. What it has already spent stays counted. A
    /// longer budget period counts from now on: payments that had already
    /// dropped out of the shorter one don't come back.
    pub fn set_policy(env: Env, agent: BytesN<32>, policy: Policy) -> Result<(), Error> {
        require_owner(&env);
        validate(&policy)?;
        let mut record = load_agent(&env, &agent)?;
        record.policy = policy.clone();
        save_agent(&env, &agent, &record);
        PolicyChanged { agent, policy }.publish(&env);
        Ok(())
    }

    pub fn set_paused(env: Env, agent: BytesN<32>, paused: bool) -> Result<(), Error> {
        require_owner(&env);
        let mut record = load_agent(&env, &agent)?;
        record.paused = paused;
        save_agent(&env, &agent, &record);
        PausedChanged { agent, paused }.publish(&env);
        Ok(())
    }

    /// Revokes an agent immediately. Its key can never authorize anything
    /// again, and can't be added back.
    pub fn remove_agent(env: Env, agent: BytesN<32>) {
        require_owner(&env);
        env.storage().persistent().remove(&DataKey::Agent(agent.clone()));
        env.storage().persistent().remove(&DataKey::Spend(agent.clone()));
        let removed = DataKey::Removed(agent.clone());
        env.storage().persistent().set(&removed, &true);
        bump(&env, &removed);
        AgentRemoved { agent }.publish(&env);
    }

    /// Approves one payment the policy would otherwise refuse. This is how an
    /// "ask me first" request from an agent gets answered on-chain. It is only
    /// used by a payment the policy or the wallet's cap refuses, so payments the
    /// agent could make anyway don't use it up. It counts toward the wallet's
    /// cap but may go over it. `expires_at` 0 means it never expires.
    pub fn approve_once(
        env: Env,
        agent: BytesN<32>,
        payee: Address,
        amount: i128,
        expires_at: u64,
    ) -> Result<(), Error> {
        require_owner(&env);
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if expires_at != 0 && expires_at <= env.ledger().timestamp() {
            return Err(Error::InvalidExpiry);
        }
        load_agent(&env, &agent)?;
        let key = DataKey::Allowance(agent.clone(), payee.clone());
        env.storage().persistent().set(&key, &Allowance { amount, expires_at });
        bump(&env, &key);
        ApprovalGranted { agent, payee, amount, expires_at }.publish(&env);
        Ok(())
    }

    /// Moves funds out of the wallet. Only the owner can do this.
    pub fn withdraw(env: Env, token: Address, to: Address, amount: i128) {
        require_owner(&env);
        token::Client::new(&env, &token).transfer(&env.current_contract_address(), &to, &amount);
        Withdrawn { token, to, amount }.publish(&env);
    }

    pub fn agent(env: Env, agent: BytesN<32>) -> Option<Agent> {
        env.storage().persistent().get(&DataKey::Agent(agent))
    }

    /// What the agent can still send now without an approval: what is left of
    /// its own budget, or of the wallet's cap if that is less.
    pub fn remaining(env: Env, agent: BytesN<32>) -> Result<i128, Error> {
        let policy = load_agent(&env, &agent)?.policy;
        let sent = load_slices(&env, &DataKey::Spend(agent), policy.window_secs);
        let own = (policy.budget - total(&sent)).max(0);
        Ok(match Self::wallet_remaining(env, policy.token) {
            Some(wallet) => own.min(wallet),
            None => own,
        })
    }
}

#[contractimpl]
impl CustomAccountInterface for AgentWallet {
    type Signature = Signature;
    type Error = Error;

    #[allow(non_snake_case)]
    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        signature: Signature,
        auth_contexts: Vec<Context>,
    ) -> Result<(), Error> {
        match signature {
            // The owner's passkeys may authorize anything for this wallet.
            Signature::Passkey(passkey_signature) => {
                let passkey: BytesN<65> =
                    env.storage().instance().get(&DataKey::Passkey).ok_or(Error::NoPasskey)?;
                verify_passkey(&env, &signature_payload, &passkey, &passkey_signature)
            }
            Signature::Backup(passkey_signature) => {
                let passkey: BytesN<65> =
                    env.storage().instance().get(&DataKey::BackupPasskey).ok_or(Error::NoPasskey)?;
                verify_passkey(&env, &signature_payload, &passkey, &passkey_signature)
            }
            Signature::Agent(agent_signature) => {
                check_agent(env, signature_payload, agent_signature, auth_contexts)
            }
        }
    }
}

/// An agent may only make token transfers, inside its policy.
fn check_agent(
    env: Env,
    signature_payload: Hash<32>,
    signature: AgentSignature,
    auth_contexts: Vec<Context>,
) -> Result<(), Error> {
    // Panics, and so rejects the authorization, on a bad signature.
    env.crypto().ed25519_verify(
        &signature.public_key,
        &signature_payload.into(),
        &signature.signature,
    );

    let key = signature.public_key;
    let record = load_agent(&env, &key)?;
    let policy = &record.policy;
    let now = env.ledger().timestamp();
    if record.paused {
        return Err(Error::AgentPaused);
    }
    if policy.expires_at != 0 && now >= policy.expires_at {
        return Err(Error::AgentExpired);
    }

    let spend_key = DataKey::Spend(key.clone());
    let mut spent = load_slices(&env, &spend_key, policy.window_secs);
    let cap: Option<WalletCap> = env.storage().instance().get(&DataKey::Cap(policy.token.clone()));
    let cap_key = DataKey::CapSpend(policy.token.clone());
    let mut wallet_spent = match &cap {
        Some(cap) => load_slices(&env, &cap_key, cap.window_secs),
        None => Vec::new(&env),
    };
    for context in auth_contexts.iter() {
        let (payee, amount) = transfer_args(&env, &context, policy)?;

        // The policy first, so a payment it allows never uses up an approval
        // the owner gave for something else.
        let refusal = if !policy.payees.is_empty() && !policy.payees.contains(&payee) {
            Some(Error::PayeeNotAllowed)
        } else if amount > policy.per_tx {
            Some(Error::OverPerTxLimit)
        } else if total(&spent) + amount > policy.budget {
            Some(Error::OverBudget)
        } else if cap.as_ref().is_some_and(|cap| total(&wallet_spent) + amount > cap.budget) {
            Some(Error::OverWalletCap)
        } else {
            None
        };
        if let Some(refusal) = refusal {
            // Beyond the policy or the cap: only a live owner approval for this payee covers it.
            let allowance_key = DataKey::Allowance(key.clone(), payee.clone());
            let allowance: Option<Allowance> = env.storage().persistent().get(&allowance_key);
            match allowance {
                Some(allowance)
                    if (allowance.expires_at == 0 || now < allowance.expires_at) && amount <= allowance.amount =>
                {
                    env.storage().persistent().remove(&allowance_key);
                }
                _ => return Err(refusal),
            }
        } else {
            record_spend(&mut spent, now, policy.window_secs, amount);
        }
        // Everything an agent sends counts toward the wallet's cap, approved or not.
        if let Some(cap) = &cap {
            record_spend(&mut wallet_spent, now, cap.window_secs, amount);
        }
        AgentSpend { agent: key.clone(), payee, amount, approved_by_owner: refusal.is_some() }.publish(&env);
    }

    env.storage().persistent().set(&spend_key, &spent);
    bump(&env, &spend_key);
    if cap.is_some() {
        env.storage().persistent().set(&cap_key, &wallet_spent);
        bump(&env, &cap_key);
    }
    bump(&env, &DataKey::Agent(key));
    env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    Ok(())
}

/// Verifies a WebAuthn assertion: the challenge in clientDataJSON must be this
/// payload, the user must have been present, and the P-256 signature over
/// authenticatorData || sha256(clientDataJSON) must match the passkey.
fn verify_passkey(
    env: &Env,
    payload: &Hash<32>,
    passkey: &BytesN<65>,
    signature: &PasskeySignature,
) -> Result<(), Error> {
    let auth_data = &signature.authenticator_data;
    // 32-byte RP ID hash, 1 flags byte, 4-byte counter; flag bit 0 = user present.
    if auth_data.len() < 37 || auth_data.get(32).unwrap_or(0) & 0x01 == 0 {
        return Err(Error::InvalidPasskeySignature);
    }

    let client_data = &signature.client_data_json;
    let length = client_data.len() as usize;
    if length > MAX_CLIENT_DATA {
        return Err(Error::InvalidPasskeySignature);
    }
    let mut buffer = [0u8; MAX_CLIENT_DATA];
    client_data.copy_into_slice(&mut buffer[..length]);

    // "challenge":"<43 base64url characters>"
    let mut expected = [0u8; 13 + 43 + 1];
    expected[..13].copy_from_slice(b"\"challenge\":\"");
    base64url(&payload.to_array(), &mut expected[13..56]);
    expected[56] = b'"';
    if !contains(&buffer[..length], &expected) {
        return Err(Error::InvalidPasskeySignature);
    }

    let mut message = auth_data.clone();
    message.append(&Bytes::from(env.crypto().sha256(client_data)));
    let digest = env.crypto().sha256(&message);
    // Panics, and so rejects the authorization, on a bad signature.
    env.crypto().secp256r1_verify(passkey, &digest, &signature.signature);
    Ok(())
}

/// Base64url without padding: 32 bytes in, 43 characters out.
fn base64url(input: &[u8; 32], out: &mut [u8]) {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut o = 0;
    let mut i = 0;
    while i + 3 <= input.len() {
        let n = (input[i] as u32) << 16 | (input[i + 1] as u32) << 8 | input[i + 2] as u32;
        for shift in [18, 12, 6, 0] {
            out[o] = ALPHABET[(n >> shift & 63) as usize];
            o += 1;
        }
        i += 3;
    }
    // The last 2 bytes give 3 characters.
    let n = (input[30] as u32) << 16 | (input[31] as u32) << 8;
    for shift in [18, 12, 6] {
        out[o] = ALPHABET[(n >> shift & 63) as usize];
        o += 1;
    }
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.windows(needle.len()).any(|window| window == needle)
}

/// Accepts only `transfer(from, to, amount)` on the policy's token, and
/// returns the payee and amount.
fn transfer_args(env: &Env, context: &Context, policy: &Policy) -> Result<(Address, i128), Error> {
    let call = match context {
        Context::Contract(call) => call,
        _ => return Err(Error::NotATransfer),
    };
    if call.fn_name != symbol_short!("transfer") || call.args.len() != 3 {
        return Err(Error::NotATransfer);
    }
    if call.contract != policy.token {
        return Err(Error::WrongToken);
    }
    // Only money leaving this wallet. The network only asks this wallet to
    // authorize its own transfers, so this is a second line of defence.
    let from = Address::try_from_val(env, &call.args.get_unchecked(0)).map_err(|_| Error::NotATransfer)?;
    if from != env.current_contract_address() {
        return Err(Error::NotATransfer);
    }
    // Since protocol 23 the SAC takes a muxed destination; plain addresses convert too.
    let to = MuxedAddress::try_from_val(env, &call.args.get_unchecked(1))
        .map_err(|_| Error::NotATransfer)?;
    let amount =
        i128::try_from_val(env, &call.args.get_unchecked(2)).map_err(|_| Error::NotATransfer)?;
    if amount <= 0 {
        return Err(Error::InvalidAmount);
    }
    Ok((to.address(), amount))
}

fn require_owner(env: &Env) {
    let owner: Address = env.storage().instance().get(&DataKey::Owner).unwrap();
    owner.require_auth();
    env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn require_recovery_address(env: &Env) -> Result<(), Error> {
    let address: Address =
        env.storage().instance().get(&DataKey::RecoveryAddress).ok_or(Error::NoRecoveryAddress)?;
    address.require_auth();
    env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    Ok(())
}

/// Whether `owner` or `passkey` (exactly one) could own this wallet.
fn check_owner(env: &Env, owner: &Option<Address>, passkey: &Option<BytesN<65>>) -> Result<(), Error> {
    match (owner, passkey) {
        // Owning itself without a passkey, nothing could ever authorize for it again.
        (Some(owner), None) if *owner != env.current_contract_address() => Ok(()),
        (None, Some(passkey)) if is_public_key(passkey) => Ok(()),
        _ => Err(Error::InvalidOwner),
    }
}

/// An uncompressed secp256r1 key starts with 4.
fn is_public_key(passkey: &BytesN<65>) -> bool {
    passkey.get_unchecked(0) == 0x04
}

/// The one place the wallet gets an owner. Whatever the last owner set up to get
/// back in goes, so nobody who used to own the wallet keeps a key to it.
fn become_owner(env: &Env, owner: Option<Address>, passkey: Option<BytesN<65>>) -> Result<(), Error> {
    check_owner(env, &owner, &passkey)?;
    let store = env.storage().instance();
    store.set(&DataKey::Owner, &owner.unwrap_or(env.current_contract_address()));
    match passkey {
        Some(passkey) => store.set(&DataKey::Passkey, &passkey),
        None => store.remove(&DataKey::Passkey),
    }
    store.remove(&DataKey::BackupPasskey);
    store.remove(&DataKey::RecoveryAddress);
    store.remove(&DataKey::PendingRecovery);
    Ok(())
}

fn recovery_changed(env: &Env) {
    let store = env.storage().instance();
    RecoveryChanged {
        backup_passkey: store.get(&DataKey::BackupPasskey),
        address: store.get(&DataKey::RecoveryAddress),
    }
    .publish(env);
}

fn validate(policy: &Policy) -> Result<(), Error> {
    if policy.per_tx <= 0 || policy.budget <= 0 || policy.window_secs == 0 || policy.per_tx > policy.budget {
        return Err(Error::InvalidPolicy);
    }
    Ok(())
}

fn load_agent(env: &Env, agent: &BytesN<32>) -> Result<Agent, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Agent(agent.clone()))
        .ok_or(Error::UnknownAgent)
}

fn save_agent(env: &Env, agent: &BytesN<32>, record: &Agent) {
    let key = DataKey::Agent(agent.clone());
    env.storage().persistent().set(&key, record);
    bump(env, &key);
}

// Rolling budgets.
//
// A budget holds for every period of `window_secs`, wherever it starts. Keeping
// each payment to check that would grow without end, so payments are added up in
// slices of a thirtieth of the period. A slice counts in full until a whole
// period after its *end*, so each payment in it counts for at least the period
// and at most one slice longer: rounding only ever makes the limit stricter.

/// What was sent under `key` and still counts now, oldest slice first.
fn load_slices(env: &Env, key: &DataKey, window_secs: u64) -> Vec<Slice> {
    let now = env.ledger().timestamp();
    let stored: Vec<Slice> = env.storage().persistent().get(key).unwrap_or(Vec::new(env));
    let mut live = Vec::new(env);
    for slice in stored.iter() {
        if now < slice.end.saturating_add(window_secs) {
            live.push_back(slice);
        }
    }
    live
}

fn total(slices: &Vec<Slice>) -> i128 {
    slices.iter().map(|slice| slice.amount).sum()
}

/// Adds a payment made now.
fn record_spend(slices: &mut Vec<Slice>, now: u64, window_secs: u64, amount: i128) {
    let length = (window_secs - 1) / SLICES + 1;
    let mut slice = Slice { end: (now / length + 1).saturating_mul(length), amount };
    if let Some(last) = slices.last() {
        // The same slice; or, after the period was shortened, a longer one that
        // is still running. The later end keeps both payments counted long enough.
        if last.end >= slice.end {
            slice = Slice { end: last.end, amount: last.amount + amount };
            slices.pop_back();
        }
    }
    slices.push_back(slice);
    // Changing the period can leave slices of different lengths. Joining the two
    // oldest, with the later end, keeps the storage bounded and the limit strict.
    while slices.len() > MAX_SLICES {
        let first = slices.pop_front_unchecked();
        let mut second = slices.pop_front_unchecked();
        second.amount += first.amount;
        slices.push_front(second);
    }
}

fn bump(env: &Env, key: &DataKey) {
    env.storage().persistent().extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

mod test;
