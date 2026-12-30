#![cfg(test)]

extern crate std;

use super::*;
use p256::ecdsa::{signature::hazmat::PrehashSigner, Signature as P256Signature, SigningKey as PasskeyKey};
use std::format;
use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    auth::ContractContext,
    testutils::{Address as _, BytesN as _, Events as _, Ledger, MockAuth, MockAuthInvoke},
    Event as _,
    vec, Address, BytesN, Env, IntoVal, Val,
};

const USDC: i128 = 10_000_000; // 7 decimals
const DAY: u64 = 86_400;

struct Setup {
    env: Env,
    wallet: Address,
    client: AgentWalletClient<'static>,
    token: Address,
    agent: SigningKey,
    merchant: Address,
}

fn setup() -> Setup {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000_000);

    let owner = Address::generate(&env);
    let wallet = env.register(AgentWallet, (Some(owner.clone()), None::<BytesN<65>>));
    let client = AgentWalletClient::new(&env, &wallet);

    let issuer = Address::generate(&env);
    let token = env.register_stellar_asset_contract_v2(issuer).address();
    token::StellarAssetClient::new(&env, &token).mint(&wallet, &(1_000 * USDC));

    let agent = SigningKey::from_bytes(&[7; 32]);
    let merchant = Address::generate(&env);
    client.add_agent(
        &public_key(&env, &agent),
        &Policy {
            token: token.clone(),
            per_tx: 25 * USDC,
            budget: 100 * USDC,
            window_secs: 30 * DAY,
            expires_at: 0,
            payees: vec![&env],
        },
    );

    Setup { env, wallet, client, token, agent, merchant }
}

fn public_key(env: &Env, key: &SigningKey) -> BytesN<32> {
    BytesN::from_array(env, &key.verifying_key().to_bytes())
}

fn transfer(env: &Env, token: &Address, from: &Address, to: &Address, amount: i128) -> Context {
    let args: Vec<Val> = vec![env, from.into_val(env), to.into_val(env), amount.into_val(env)];
    Context::Contract(ContractContext {
        contract: token.clone(),
        fn_name: symbol_short!("transfer"),
        args,
    })
}

/// Runs the wallet's `__check_auth` the way the network would.
fn check(s: &Setup, key: &SigningKey, contexts: Vec<Context>) -> Result<(), Error> {
    let payload = BytesN::<32>::random(&s.env);
    let signature = Signature::Agent(AgentSignature {
        public_key: public_key(&s.env, key),
        signature: BytesN::from_array(&s.env, &key.sign(&payload.to_array()).to_bytes()),
    });
    match s.env.try_invoke_contract_check_auth::<Error>(
        &s.wallet,
        &payload,
        signature.into_val(&s.env),
        &contexts,
    ) {
        Ok(()) => Ok(()),
        Err(Ok(error)) => Err(error),
        Err(Err(other)) => panic!("unexpected host error: {other:?}"),
    }
}

fn pay(s: &Setup, amount: i128) -> Result<(), Error> {
    let to = s.merchant.clone();
    check(s, &s.agent, vec![&s.env, transfer(&s.env, &s.token, &s.wallet, &to, amount)])
}

#[test]
fn pays_within_policy_and_tracks_budget() {
    let s = setup();
    assert_eq!(pay(&s, 20 * USDC), Ok(()));
    assert_eq!(s.client.remaining(&public_key(&s.env, &s.agent)), 80 * USDC);
}

#[test]
fn refuses_over_per_tx_limit() {
    let s = setup();
    assert_eq!(pay(&s, 26 * USDC), Err(Error::OverPerTxLimit));
}

#[test]
fn refuses_over_budget_until_the_period_has_passed() {
    let s = setup();
    for _ in 0..4 {
        assert_eq!(pay(&s, 25 * USDC), Ok(()));
    }
    assert_eq!(pay(&s, 1 * USDC), Err(Error::OverBudget));

    // Spending is remembered by the day, and a day counts until 30 days after its end.
    s.env.ledger().set_timestamp(1_000_000 + 30 * DAY - 1);
    assert_eq!(pay(&s, 1 * USDC), Err(Error::OverBudget));
    s.env.ledger().set_timestamp(1_000_000 + 31 * DAY);
    assert_eq!(pay(&s, 25 * USDC), Ok(()));
}

#[test]
fn refuses_unknown_paused_and_expired_agents() {
    let s = setup();
    let stranger = SigningKey::from_bytes(&[9; 32]);
    let ctx = vec![&s.env, transfer(&s.env, &s.token, &s.wallet, &s.merchant, USDC)];
    assert_eq!(check(&s, &stranger, ctx), Err(Error::UnknownAgent));

    let key = public_key(&s.env, &s.agent);
    s.client.set_paused(&key, &true);
    assert_eq!(pay(&s, USDC), Err(Error::AgentPaused));
    s.client.set_paused(&key, &false);

    let mut policy = s.client.agent(&key).unwrap().policy;
    policy.expires_at = 1_000_001;
    s.client.set_policy(&key, &policy);
    s.env.ledger().set_timestamp(1_000_001);
    assert_eq!(pay(&s, USDC), Err(Error::AgentExpired));
}

#[test]
fn refuses_anything_but_a_transfer_of_the_policy_token() {
    let s = setup();
    let other_token = s.env.register_stellar_asset_contract_v2(Address::generate(&s.env)).address();
    let ctx = vec![&s.env, transfer(&s.env, &other_token, &s.wallet, &s.merchant, USDC)];
    assert_eq!(check(&s, &s.agent, ctx), Err(Error::WrongToken));

    let approve = Context::Contract(ContractContext {
        contract: s.token.clone(),
        fn_name: symbol_short!("approve"),
        args: vec![&s.env, s.wallet.into_val(&s.env)],
    });
    assert_eq!(check(&s, &s.agent, vec![&s.env, approve]), Err(Error::NotATransfer));
}

#[test]
fn enforces_payee_allowlist() {
    let s = setup();
    let key = public_key(&s.env, &s.agent);
    let mut policy = s.client.agent(&key).unwrap().policy;
    policy.payees = vec![&s.env, Address::generate(&s.env)];
    s.client.set_policy(&key, &policy);
    assert_eq!(pay(&s, USDC), Err(Error::PayeeNotAllowed));
}

#[test]
fn owner_approval_covers_one_payment_once() {
    let s = setup();
    let key = public_key(&s.env, &s.agent);
    s.client.approve_once(&key, &s.merchant, &(84 * USDC), &0);

    assert_eq!(pay(&s, 84 * USDC), Ok(()));
    // Approved payments don't use up the agent's own budget.
    assert_eq!(s.client.remaining(&key), 100 * USDC);
    // And the approval is gone once used.
    assert_eq!(pay(&s, 84 * USDC), Err(Error::OverPerTxLimit));
}

#[test]
fn revoked_agent_can_no_longer_pay() {
    let s = setup();
    s.client.remove_agent(&public_key(&s.env, &s.agent));
    assert_eq!(pay(&s, USDC), Err(Error::UnknownAgent));
}

#[test]
fn owner_can_withdraw() {
    let s = setup();
    let to = Address::generate(&s.env);
    s.client.withdraw(&s.token, &to, &(10 * USDC));
    assert_eq!(token::Client::new(&s.env, &s.token).balance(&to), 10 * USDC);
}

#[test]
fn rejects_invalid_policy() {
    let s = setup();
    let other = BytesN::<32>::random(&s.env);
    let policy = Policy {
        token: s.token.clone(),
        per_tx: 0,
        budget: USDC,
        window_secs: DAY,
        expires_at: 0,
        payees: vec![&s.env],
    };
    assert_eq!(s.client.try_add_agent(&other, &policy), Err(Ok(Error::InvalidPolicy)));
}

#[test]
fn rejects_a_per_payment_limit_above_the_budget() {
    let s = setup();
    let policy = Policy {
        token: s.token.clone(),
        per_tx: 2 * USDC,
        budget: USDC,
        window_secs: DAY,
        expires_at: 0,
        payees: vec![&s.env],
    };
    let other = BytesN::<32>::random(&s.env);
    assert_eq!(s.client.try_add_agent(&other, &policy), Err(Ok(Error::InvalidPolicy)));
}

// ---------------------------------------------------------------- hardening

#[test]
fn approval_is_not_used_up_by_a_payment_the_policy_allows() {
    let s = setup();
    let key = public_key(&s.env, &s.agent);
    s.client.approve_once(&key, &s.merchant, &(30 * USDC), &0);

    // A small payment to the same payee is within the policy: it uses the budget, not the approval.
    assert_eq!(pay(&s, USDC), Ok(()));
    assert_eq!(s.client.remaining(&key), 99 * USDC);
    // So the approval is still there for the payment it was meant for.
    assert_eq!(pay(&s, 30 * USDC), Ok(()));
    assert_eq!(s.client.remaining(&key), 99 * USDC);
}

#[test]
fn approval_cannot_already_be_expired_and_stops_working_when_it_expires() {
    let s = setup();
    let key = public_key(&s.env, &s.agent);
    let now = s.env.ledger().timestamp();
    assert_eq!(
        s.client.try_approve_once(&key, &s.merchant, &(30 * USDC), &now),
        Err(Ok(Error::InvalidExpiry))
    );
    assert_eq!(
        s.client.try_approve_once(&key, &s.merchant, &(30 * USDC), &(now - 1)),
        Err(Ok(Error::InvalidExpiry))
    );

    s.client.approve_once(&key, &s.merchant, &(30 * USDC), &(now + 60));
    s.env.ledger().set_timestamp(now + 60);
    assert_eq!(pay(&s, 30 * USDC), Err(Error::OverPerTxLimit));
}

#[test]
fn approval_only_covers_its_amount_and_payee() {
    let s = setup();
    let key = public_key(&s.env, &s.agent);
    s.client.approve_once(&key, &s.merchant, &(30 * USDC), &0);
    assert_eq!(pay(&s, 31 * USDC), Err(Error::OverPerTxLimit));

    let elsewhere = Address::generate(&s.env);
    let ctx = vec![&s.env, transfer(&s.env, &s.token, &s.wallet, &elsewhere, 30 * USDC)];
    assert_eq!(check(&s, &s.agent, ctx), Err(Error::OverPerTxLimit));
}

#[test]
fn removed_agent_cannot_be_added_back() {
    let s = setup();
    let key = public_key(&s.env, &s.agent);
    // An approval the agent never used...
    s.client.approve_once(&key, &s.merchant, &(30 * USDC), &0);
    s.client.remove_agent(&key);
    // ...can't come back with the key.
    let policy = Policy {
        token: s.token.clone(),
        per_tx: 25 * USDC,
        budget: 100 * USDC,
        window_secs: 30 * DAY,
        expires_at: 0,
        payees: vec![&s.env],
    };
    assert_eq!(s.client.try_add_agent(&key, &policy), Err(Ok(Error::AgentRemoved)));
    assert_eq!(pay(&s, 30 * USDC), Err(Error::UnknownAgent));
}

#[test]
fn refuses_a_transfer_from_another_address() {
    let s = setup();
    let someone = Address::generate(&s.env);
    let ctx = vec![&s.env, transfer(&s.env, &s.token, &someone, &s.merchant, USDC)];
    assert_eq!(check(&s, &s.agent, ctx), Err(Error::NotATransfer));
}

#[test]
fn several_transfers_in_one_authorization_count_together() {
    let s = setup();
    let key = public_key(&s.env, &s.agent);
    let t = |amount| transfer(&s.env, &s.token, &s.wallet, &s.merchant, amount);

    // 5 x 25 is over the 100 budget, though each one is within the per-payment limit.
    let over = vec![&s.env, t(25 * USDC), t(25 * USDC), t(25 * USDC), t(25 * USDC), t(25 * USDC)];
    assert_eq!(check(&s, &s.agent, over), Err(Error::OverBudget));
    // The refused authorization spent nothing.
    assert_eq!(s.client.remaining(&key), 100 * USDC);

    let within = vec![&s.env, t(25 * USDC), t(25 * USDC), t(10 * USDC)];
    assert_eq!(check(&s, &s.agent, within), Ok(()));
    assert_eq!(s.client.remaining(&key), 40 * USDC);
}

#[test]
fn owner_actions_are_recorded_on_chain() {
    let s = setup();
    let key = public_key(&s.env, &s.agent);
    let events = |s: &Setup| s.env.events().all().filter_by_contract(&s.wallet);

    let mut policy = s.client.agent(&key).unwrap().policy;
    policy.per_tx = 5 * USDC;
    s.client.set_policy(&key, &policy);
    assert_eq!(events(&s), [PolicyChanged { agent: key.clone(), policy }.to_xdr(&s.env, &s.wallet)]);

    s.client.set_paused(&key, &true);
    assert_eq!(events(&s), [PausedChanged { agent: key.clone(), paused: true }.to_xdr(&s.env, &s.wallet)]);

    s.client.approve_once(&key, &s.merchant, &(30 * USDC), &0);
    assert_eq!(
        events(&s),
        [ApprovalGranted { agent: key.clone(), payee: s.merchant.clone(), amount: 30 * USDC, expires_at: 0 }
            .to_xdr(&s.env, &s.wallet)]
    );

    let to = Address::generate(&s.env);
    s.client.withdraw(&s.token, &to, &USDC);
    assert_eq!(
        events(&s),
        [Withdrawn { token: s.token.clone(), to, amount: USDC }.to_xdr(&s.env, &s.wallet)]
    );

    let new_owner = Address::generate(&s.env);
    s.client.set_owner(&new_owner);
    assert_eq!(events(&s), [OwnerChanged { owner: new_owner, passkey: None }.to_xdr(&s.env, &s.wallet)]);
}

// ---------------------------------------------------------------- passkey owners

fn passkey_public_key(env: &Env, key: &PasskeyKey) -> BytesN<65> {
    let point = key.verifying_key().to_encoded_point(false);
    BytesN::from_array(env, point.as_bytes().try_into().unwrap())
}

/// Builds the assertion a browser returns from navigator.credentials.get()
/// with `challenge` as the challenge, signed by `key`.
fn passkey_assertion(env: &Env, key: &PasskeyKey, challenge: &BytesN<32>) -> Signature {
    let mut authenticator_data = [0u8; 37];
    authenticator_data[32] = 0x05; // user present + user verified

    let mut encoded = [0u8; 43];
    base64url(&challenge.to_array(), &mut encoded);
    let client_data = format!(
        r#"{{"type":"webauthn.get","challenge":"{}","origin":"http://localhost:5173","crossOrigin":false}}"#,
        core::str::from_utf8(&encoded).unwrap()
    );

    let client_data = Bytes::from_slice(env, client_data.as_bytes());
    let mut message = Bytes::from_slice(env, &authenticator_data);
    message.append(&Bytes::from(env.crypto().sha256(&client_data)));
    let digest = env.crypto().sha256(&message).to_array();

    let signature: P256Signature = key.sign_prehash(&digest).unwrap();
    let signature = signature.normalize_s().unwrap_or(signature);
    let (r, s) = signature.split_bytes();
    let mut bytes = [0u8; 64];
    bytes[..32].copy_from_slice(&r);
    bytes[32..].copy_from_slice(&s);

    Signature::Passkey(PasskeySignature {
        authenticator_data: Bytes::from_slice(env, &authenticator_data),
        client_data_json: client_data,
        signature: BytesN::from_array(env, &bytes),
    })
}

fn check_passkey(env: &Env, wallet: &Address, signature: Signature, payload: &BytesN<32>) -> Result<(), Error> {
    let contexts: Vec<Context> = vec![env];
    match env.try_invoke_contract_check_auth::<Error>(wallet, payload, signature.into_val(env), &contexts) {
        Ok(()) => Ok(()),
        Err(Ok(error)) => Err(error),
        Err(Err(other)) => panic!("host error: {other:?}"),
    }
}

fn passkey_wallet() -> (Env, Address, PasskeyKey) {
    let env = Env::default();
    let key = PasskeyKey::from_slice(&[3u8; 32]).unwrap();
    let wallet = env.register(AgentWallet, (None::<Address>, Some(passkey_public_key(&env, &key))));
    (env, wallet, key)
}

#[test]
fn passkey_wallet_owns_itself() {
    let (env, wallet, key) = passkey_wallet();
    let client = AgentWalletClient::new(&env, &wallet);
    assert_eq!(client.owner(), wallet);
    assert_eq!(client.passkey(), Some(passkey_public_key(&env, &key)));
}

#[test]
fn passkey_signature_for_this_payload_authorizes() {
    let (env, wallet, key) = passkey_wallet();
    let payload = BytesN::<32>::random(&env);
    assert_eq!(check_passkey(&env, &wallet, passkey_assertion(&env, &key, &payload), &payload), Ok(()));
}

#[test]
fn passkey_signature_for_another_payload_is_refused() {
    let (env, wallet, key) = passkey_wallet();
    let payload = BytesN::<32>::random(&env);
    let other = BytesN::<32>::random(&env);
    assert_eq!(
        check_passkey(&env, &wallet, passkey_assertion(&env, &key, &other), &payload),
        Err(Error::InvalidPasskeySignature)
    );
}

#[test]
fn another_passkey_cannot_sign() {
    let (env, wallet, _) = passkey_wallet();
    let stranger = PasskeyKey::from_slice(&[4u8; 32]).unwrap();
    let payload = BytesN::<32>::random(&env);
    let contexts: Vec<Context> = vec![&env];
    let result = env.try_invoke_contract_check_auth::<Error>(
        &wallet,
        &payload,
        passkey_assertion(&env, &stranger, &payload).into_val(&env),
        &contexts,
    );
    assert!(result.is_err());
}

#[test]
fn address_owned_wallet_rejects_passkey_signatures() {
    let s = setup();
    let key = PasskeyKey::from_slice(&[3u8; 32]).unwrap();
    let payload = BytesN::<32>::random(&s.env);
    assert_eq!(
        check_passkey(&s.env, &s.wallet, passkey_assertion(&s.env, &key, &payload), &payload),
        Err(Error::NoPasskey)
    );
}

#[test]
fn agents_still_pay_from_a_passkey_wallet() {
    let (env, wallet, _) = passkey_wallet();
    env.mock_all_auths();
    let client = AgentWalletClient::new(&env, &wallet);
    let token = env.register_stellar_asset_contract_v2(Address::generate(&env)).address();
    let agent = SigningKey::from_bytes(&[7; 32]);
    client.add_agent(
        &public_key(&env, &agent),
        &Policy { token: token.clone(), per_tx: USDC, budget: 10 * USDC, window_secs: DAY, expires_at: 0, payees: vec![&env] },
    );

    let payload = BytesN::<32>::random(&env);
    let signature = Signature::Agent(AgentSignature {
        public_key: public_key(&env, &agent),
        signature: BytesN::from_array(&env, &agent.sign(&payload.to_array()).to_bytes()),
    });
    let merchant = Address::generate(&env);
    let contexts = vec![&env, transfer(&env, &token, &wallet, &merchant, USDC)];
    assert_eq!(
        env.try_invoke_contract_check_auth::<Error>(&wallet, &payload, signature.into_val(&env), &contexts),
        Ok(())
    );
}

// ---------------------------------------------------------------- recovery

fn uncompressed(env: &Env, seed: u8) -> BytesN<65> {
    passkey_public_key(env, &PasskeyKey::from_slice(&[seed; 32]).unwrap())
}

fn as_backup(signature: Signature) -> Signature {
    match signature {
        Signature::Passkey(assertion) => Signature::Backup(assertion),
        _ => panic!("not a passkey signature"),
    }
}

/// Whether the wallet accepts this key's signature, as `Passkey` or as `Backup`.
fn accepts(env: &Env, wallet: &Address, key: &PasskeyKey, backup: bool) -> bool {
    let payload = BytesN::<32>::random(env);
    let assertion = passkey_assertion(env, key, &payload);
    let signature = if backup { as_backup(assertion) } else { assertion };
    let contexts: Vec<Context> = vec![env];
    env.try_invoke_contract_check_auth::<Error>(wallet, &payload, signature.into_val(env), &contexts).is_ok()
}

/// Who has to authorize the next call, instead of everyone.
fn only<'a>(who: &'a Address, invoke: &'a MockAuthInvoke<'a>) -> [MockAuth<'a>; 1] {
    [MockAuth { address: who, invoke }]
}

#[test]
fn backup_passkey_signs_for_the_owner_until_it_is_removed() {
    let (env, wallet, first) = passkey_wallet();
    env.mock_all_auths();
    let client = AgentWalletClient::new(&env, &wallet);
    let backup = PasskeyKey::from_slice(&[5; 32]).unwrap();
    assert!(!accepts(&env, &wallet, &backup, true));

    client.set_backup_passkey(&Some(uncompressed(&env, 5)));
    assert_eq!(client.recovery().backup_passkey, Some(uncompressed(&env, 5)));
    assert!(accepts(&env, &wallet, &backup, true));
    // Each key only works as itself, and a third key as neither.
    assert!(!accepts(&env, &wallet, &backup, false));
    assert!(!accepts(&env, &wallet, &first, true));
    assert!(accepts(&env, &wallet, &first, false));
    let stranger = PasskeyKey::from_slice(&[4; 32]).unwrap();
    assert!(!accepts(&env, &wallet, &stranger, true));

    client.set_backup_passkey(&None);
    assert!(!accepts(&env, &wallet, &backup, true));
    assert!(accepts(&env, &wallet, &first, false));
}

#[test]
fn backup_signature_must_be_for_this_payload() {
    let (env, wallet, _) = passkey_wallet();
    env.mock_all_auths();
    AgentWalletClient::new(&env, &wallet).set_backup_passkey(&Some(uncompressed(&env, 5)));
    let backup = PasskeyKey::from_slice(&[5; 32]).unwrap();
    let payload = BytesN::<32>::random(&env);
    let other = BytesN::<32>::random(&env);
    assert_eq!(
        check_passkey(&env, &wallet, as_backup(passkey_assertion(&env, &backup, &other)), &payload),
        Err(Error::InvalidPasskeySignature)
    );
}

#[test]
fn backup_passkey_must_be_another_key_on_a_passkey_wallet() {
    let (env, wallet, _) = passkey_wallet();
    env.mock_all_auths();
    let client = AgentWalletClient::new(&env, &wallet);
    assert_eq!(client.try_set_backup_passkey(&Some(uncompressed(&env, 3))), Err(Ok(Error::InvalidOwner)));
    let garbage = BytesN::from_array(&env, &[0; 65]);
    assert_eq!(client.try_set_backup_passkey(&Some(garbage)), Err(Ok(Error::InvalidOwner)));

    let s = setup();
    assert_eq!(s.client.try_set_backup_passkey(&Some(uncompressed(&s.env, 5))), Err(Ok(Error::NoPasskey)));
}

/// A passkey wallet whose recovery address is `recovery`.
fn recoverable() -> (Env, Address, AgentWalletClient<'static>, Address) {
    let (env, wallet, _) = passkey_wallet();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000_000);
    let client = AgentWalletClient::new(&env, &wallet);
    let recovery = Address::generate(&env);
    client.set_recovery_address(&Some(recovery.clone()));
    client.set_backup_passkey(&Some(uncompressed(&env, 5)));
    (env, wallet, client, recovery)
}

#[test]
fn recovery_replaces_a_lost_passkey_after_seven_days() {
    let (env, wallet, client, recovery) = recoverable();
    client.start_recovery(&None, &Some(uncompressed(&env, 6)));
    assert_eq!(client.pending_recovery().unwrap().ready_at, 1_000_000 + 7 * DAY);

    // Nothing has changed yet, and it can't be hurried.
    let old = PasskeyKey::from_slice(&[3; 32]).unwrap();
    let new = PasskeyKey::from_slice(&[6; 32]).unwrap();
    assert!(accepts(&env, &wallet, &old, false));
    assert!(!accepts(&env, &wallet, &new, false));
    assert_eq!(client.try_complete_recovery(), Err(Ok(Error::RecoveryNotReady)));
    env.ledger().set_timestamp(1_000_000 + 7 * DAY - 1);
    assert_eq!(client.try_complete_recovery(), Err(Ok(Error::RecoveryNotReady)));

    env.ledger().set_timestamp(1_000_000 + 7 * DAY);
    client.complete_recovery();
    assert_eq!(client.owner(), wallet);
    assert_eq!(client.passkey(), Some(uncompressed(&env, 6)));
    assert!(accepts(&env, &wallet, &new, false));
    // Neither old key works any more, and the recovery address is used up.
    assert!(!accepts(&env, &wallet, &old, false));
    assert!(!accepts(&env, &wallet, &PasskeyKey::from_slice(&[5; 32]).unwrap(), true));
    assert_eq!(client.recovery(), Recovery { backup_passkey: None, address: None });
    assert_eq!(client.pending_recovery(), None);
    assert_eq!(client.try_start_recovery(&Some(recovery), &None), Err(Ok(Error::NoRecoveryAddress)));
    assert_eq!(client.try_complete_recovery(), Err(Ok(Error::NoRecoveryAddress)));
}

#[test]
fn recovery_can_hand_an_address_wallet_to_another_address_and_keeps_agents() {
    let s = setup();
    let key = public_key(&s.env, &s.agent);
    assert_eq!(pay(&s, 20 * USDC), Ok(()));
    let new_owner = Address::generate(&s.env);
    s.client.set_recovery_address(&Some(Address::generate(&s.env)));
    s.client.start_recovery(&Some(new_owner.clone()), &None);
    s.env.ledger().set_timestamp(1_000_000 + 7 * DAY);
    s.client.complete_recovery();
    assert_eq!(s.client.owner(), new_owner);
    assert_eq!(s.client.passkey(), None);
    assert_eq!(s.client.remaining(&key), 80 * USDC);
}

#[test]
fn owner_can_cancel_a_recovery_even_after_the_delay() {
    let (env, _, client, _) = recoverable();
    assert_eq!(client.try_cancel_recovery(), Err(Ok(Error::NoPendingRecovery)));

    client.start_recovery(&None, &Some(uncompressed(&env, 6)));
    env.ledger().set_timestamp(1_000_000 + 8 * DAY);
    client.cancel_recovery();
    assert_eq!(client.try_complete_recovery(), Err(Ok(Error::NoPendingRecovery)));
    assert_eq!(client.passkey(), Some(uncompressed(&env, 3)));
}

#[test]
fn starting_again_starts_the_delay_again() {
    let (env, _, client, _) = recoverable();
    client.start_recovery(&None, &Some(uncompressed(&env, 6)));
    // Swapping the new owner at the last moment doesn't inherit the waiting time.
    env.ledger().set_timestamp(1_000_000 + 7 * DAY);
    client.start_recovery(&None, &Some(uncompressed(&env, 8)));
    assert_eq!(client.try_complete_recovery(), Err(Ok(Error::RecoveryNotReady)));
    env.ledger().set_timestamp(1_000_000 + 14 * DAY);
    client.complete_recovery();
    assert_eq!(client.passkey(), Some(uncompressed(&env, 8)));
}

#[test]
fn a_forgotten_recovery_expires() {
    let (env, _, client, _) = recoverable();
    client.start_recovery(&None, &Some(uncompressed(&env, 6)));
    env.ledger().set_timestamp(1_000_000 + 37 * DAY);
    assert_eq!(client.try_complete_recovery(), Err(Ok(Error::RecoveryExpired)));
    env.ledger().set_timestamp(1_000_000 + 37 * DAY - 1);
    client.complete_recovery();
}

#[test]
fn changing_the_recovery_address_or_the_owner_stops_a_recovery() {
    let (env, _, client, _) = recoverable();
    client.start_recovery(&None, &Some(uncompressed(&env, 6)));
    client.set_recovery_address(&Some(Address::generate(&env)));
    env.ledger().set_timestamp(1_000_000 + 7 * DAY);
    assert_eq!(client.try_complete_recovery(), Err(Ok(Error::NoPendingRecovery)));

    client.start_recovery(&None, &Some(uncompressed(&env, 6)));
    client.set_recovery_address(&None);
    assert_eq!(client.try_complete_recovery(), Err(Ok(Error::NoRecoveryAddress)));

    // A new owner starts clean: nothing the last one set up can open the wallet.
    client.set_recovery_address(&Some(Address::generate(&env)));
    client.start_recovery(&None, &Some(uncompressed(&env, 6)));
    client.set_passkey(&uncompressed(&env, 9));
    assert_eq!(client.recovery(), Recovery { backup_passkey: None, address: None });
    assert_eq!(client.pending_recovery(), None);

    client.set_recovery_address(&Some(Address::generate(&env)));
    client.set_backup_passkey(&Some(uncompressed(&env, 5)));
    client.start_recovery(&None, &Some(uncompressed(&env, 6)));
    client.set_owner(&Address::generate(&env));
    assert_eq!(client.recovery(), Recovery { backup_passkey: None, address: None });
    assert_eq!(client.pending_recovery(), None);
}

#[test]
fn nobody_but_the_recovery_address_can_start_or_complete() {
    let s = setup();
    let (env, wallet, client) = (&s.env, &s.wallet, &s.client);
    let owner = client.owner();
    let recovery = Address::generate(env);
    client.set_recovery_address(&Some(recovery.clone()));

    let new_key = Some(uncompressed(env, 6));
    let none = None::<Address>;
    let start = MockAuthInvoke {
        contract: wallet,
        fn_name: "start_recovery",
        args: (none.clone(), new_key.clone()).into_val(env),
        sub_invokes: &[],
    };
    let complete =
        MockAuthInvoke { contract: wallet, fn_name: "complete_recovery", args: vec![env], sub_invokes: &[] };
    let stranger = Address::generate(env);

    // Not a stranger, and not the owner either.
    for who in [&stranger, &owner] {
        assert!(client.mock_auths(&only(who, &start)).try_start_recovery(&none, &new_key).is_err());
    }
    assert!(client.mock_auths(&[]).try_start_recovery(&none, &new_key).is_err());
    client.mock_auths(&only(&recovery, &start)).start_recovery(&none, &new_key);

    env.ledger().set_timestamp(1_000_000 + 7 * DAY);
    for who in [&stranger, &owner] {
        assert!(client.mock_auths(&only(who, &complete)).try_complete_recovery().is_err());
    }
    client.mock_auths(&only(&recovery, &complete)).complete_recovery();
    assert_eq!(client.passkey(), new_key);
}

#[test]
fn the_recovery_address_can_do_nothing_else() {
    let s = setup();
    let recovery = Address::generate(&s.env);
    s.client.set_recovery_address(&Some(recovery.clone()));
    s.client.start_recovery(&Some(recovery.clone()), &None);
    let key = public_key(&s.env, &s.agent);
    let policy = s.client.agent(&key).unwrap().policy;
    let other = BytesN::<32>::random(&s.env);
    let cap = WalletCap { budget: USDC, window_secs: DAY };

    // Each owner call, authorized by the recovery address alone.
    macro_rules! refused {
        ($try_name:ident, $name:literal, ($($arg:expr),*)) => {{
            let invoke = MockAuthInvoke {
                contract: &s.wallet,
                fn_name: $name,
                args: vec![&s.env, $($arg.into_val(&s.env)),*],
                sub_invokes: &[],
            };
            assert!(s.client.mock_auths(&only(&recovery, &invoke)).$try_name($(&$arg),*).is_err(), $name);
        }};
    }
    refused!(try_withdraw, "withdraw", (s.token.clone(), recovery.clone(), USDC));
    refused!(try_add_agent, "add_agent", (other.clone(), policy.clone()));
    refused!(try_set_policy, "set_policy", (key.clone(), policy.clone()));
    refused!(try_set_paused, "set_paused", (key.clone(), true));
    refused!(try_remove_agent, "remove_agent", (key.clone()));
    refused!(try_approve_once, "approve_once", (key.clone(), recovery.clone(), USDC, 0u64));
    refused!(try_set_owner, "set_owner", (recovery.clone()));
    refused!(try_set_passkey, "set_passkey", (uncompressed(&s.env, 6)));
    refused!(try_set_backup_passkey, "set_backup_passkey", (Some(uncompressed(&s.env, 6))));
    refused!(try_set_recovery_address, "set_recovery_address", (None::<Address>));
    refused!(try_set_wallet_cap, "set_wallet_cap", (s.token.clone(), Some(cap.clone())));
    refused!(try_cancel_recovery, "cancel_recovery", ());
    // Nor can it sign for the wallet as an agent: its key isn't one.
    let stranger = SigningKey::from_bytes(&[9; 32]);
    let ctx = vec![&s.env, transfer(&s.env, &s.token, &s.wallet, &recovery, USDC)];
    assert_eq!(check(&s, &stranger, ctx), Err(Error::UnknownAgent));
}

#[test]
fn only_the_owner_changes_recovery_or_the_cap() {
    let s = setup();
    assert!(s.client.mock_auths(&[]).try_set_recovery_address(&Some(Address::generate(&s.env))).is_err());
    assert!(s.client.mock_auths(&[]).try_set_backup_passkey(&None).is_err());
    assert!(s.client.mock_auths(&[]).try_cancel_recovery().is_err());
    assert!(s.client.mock_auths(&[]).try_set_wallet_cap(&s.token, &None).is_err());
}

#[test]
fn agents_can_never_authorize_recovery_calls() {
    let s = setup();
    for name in [
        "set_backup_passkey", "set_recovery_address", "start_recovery", "cancel_recovery", "complete_recovery",
        "set_wallet_cap", "set_owner", "set_passkey", "transfer",
    ] {
        let call = Context::Contract(ContractContext {
            contract: s.wallet.clone(),
            fn_name: soroban_sdk::Symbol::new(&s.env, name),
            args: vec![&s.env],
        });
        assert_eq!(check(&s, &s.agent, vec![&s.env, call]), Err(Error::NotATransfer), "{name}");
    }
}

#[test]
fn an_owner_that_could_never_work_is_refused() {
    let (env, wallet, client, _) = recoverable();
    let garbage = Some(BytesN::from_array(&env, &[0; 65]));
    let someone = Some(Address::generate(&env));
    let itself = Some(wallet.clone());
    assert_eq!(client.try_start_recovery(&None, &None), Err(Ok(Error::InvalidOwner)));
    assert_eq!(client.try_start_recovery(&someone, &Some(uncompressed(&env, 6))), Err(Ok(Error::InvalidOwner)));
    assert_eq!(client.try_start_recovery(&None, &garbage), Err(Ok(Error::InvalidOwner)));
    assert_eq!(client.try_start_recovery(&itself, &None), Err(Ok(Error::InvalidOwner)));
    assert_eq!(client.try_set_owner(&wallet), Err(Ok(Error::InvalidOwner)));
    assert_eq!(client.try_set_recovery_address(&itself), Err(Ok(Error::InvalidOwner)));
    let s = setup();
    assert_eq!(s.client.try_set_recovery_address(&Some(s.client.owner())), Err(Ok(Error::InvalidOwner)));
}

#[test]
fn recovery_steps_are_recorded_on_chain() {
    let (env, wallet, client, recovery) = recoverable();
    let events = || env.events().all().filter_by_contract(&wallet);
    let key = Some(uncompressed(&env, 6));
    let pending = PendingRecovery { new_owner: None, new_passkey: key.clone(), ready_at: 1_000_000 + 7 * DAY };

    client.start_recovery(&None, &key);
    assert_eq!(events(), [RecoveryStarted { pending }.to_xdr(&env, &wallet)]);
    client.cancel_recovery();
    assert_eq!(events(), [RecoveryCancelled {}.to_xdr(&env, &wallet)]);
    client.set_backup_passkey(&None);
    assert_eq!(events(), [RecoveryChanged { backup_passkey: None, address: Some(recovery) }.to_xdr(&env, &wallet)]);
    client.start_recovery(&None, &key);
    env.ledger().set_timestamp(1_000_000 + 7 * DAY);
    client.complete_recovery();
    assert_eq!(events(), [OwnerChanged { owner: wallet.clone(), passkey: key }.to_xdr(&env, &wallet)]);
}

// ---------------------------------------------------------------- rolling budgets

#[test]
fn a_budget_cannot_be_spent_twice_around_a_reset() {
    let s = setup();
    // With fixed periods: a small payment starts one, the rest is spent at its end, and again right after.
    assert_eq!(pay(&s, USDC), Ok(()));
    s.env.ledger().set_timestamp(1_000_000 + 30 * DAY - 60);
    for _ in 0..3 {
        assert_eq!(pay(&s, 25 * USDC), Ok(()));
    }
    assert_eq!(pay(&s, 24 * USDC), Ok(()));
    s.env.ledger().set_timestamp(1_000_000 + 31 * DAY);
    // Only the first payment has dropped out.
    assert_eq!(s.client.remaining(&public_key(&s.env, &s.agent)), USDC);
    assert_eq!(pay(&s, 2 * USDC), Err(Error::OverBudget));
    assert_eq!(pay(&s, USDC), Ok(()));
}

/// Pays at random times for a long while, and checks the limit against the full
/// history: no period of 30 days, wherever it starts, may hold more than the budget.
#[test]
fn no_period_ever_holds_more_than_the_budget() {
    for window in [30 * DAY, 7 * DAY, DAY, 3_600, 100, 7, 1] {
        let s = setup();
        s.env.cost_estimate().budget().reset_unlimited();
        let key = public_key(&s.env, &s.agent);
        let mut policy = s.client.agent(&key).unwrap().policy;
        policy.window_secs = window;
        s.client.set_policy(&key, &policy);

        let mut random = 12_345u64;
        let mut next = |below: u64| {
            random = random.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            (random >> 33) % below
        };
        let mut now = 1_000_000;
        let mut paid: std::vec::Vec<(u64, i128)> = std::vec::Vec::new();
        for _ in 0..250 {
            now += next(window / 8 + 2);
            s.env.ledger().set_timestamp(now);
            let amount = (next(25) + 1) as i128 * USDC;
            let left = s.client.remaining(&key);
            // `remaining` says exactly what goes through.
            let result = pay(&s, amount);
            assert_eq!(result, if amount <= left { Ok(()) } else { Err(Error::OverBudget) });
            if result.is_ok() {
                paid.push((now, amount));
            }
            // Never looser than an exact rolling period.
            let exact: i128 = paid.iter().filter(|(at, _)| at + window > now).map(|(_, amount)| amount).sum();
            assert!(exact <= 100 * USDC);
            assert!(s.client.remaining(&key) <= 100 * USDC - exact);
            // Never more than one slice stricter.
            let slice = (window - 1) / SLICES + 1;
            let counted: i128 = paid.iter().filter(|(at, _)| at + window + slice > now).map(|(_, amount)| amount).sum();
            assert!(s.client.remaining(&key) >= 100 * USDC - counted);
            // And storage stays bounded.
            let stored: Vec<Slice> =
                s.env.as_contract(&s.wallet, || s.env.storage().persistent().get(&DataKey::Spend(key.clone())).unwrap());
            assert!(stored.len() <= MAX_SLICES);
        }
    }
}

#[test]
fn changing_the_period_never_forgets_what_still_counts() {
    let s = setup();
    let key = public_key(&s.env, &s.agent);
    let mut policy = s.client.agent(&key).unwrap().policy;
    for _ in 0..4 {
        assert_eq!(pay(&s, 25 * USDC), Ok(()));
    }
    // Shorter and longer again, without a payment in between, changes nothing.
    policy.window_secs = DAY;
    s.client.set_policy(&key, &policy);
    assert_eq!(s.client.remaining(&key), 0);
    policy.window_secs = 90 * DAY;
    s.client.set_policy(&key, &policy);
    s.env.ledger().set_timestamp(1_000_000 + 60 * DAY);
    assert_eq!(pay(&s, USDC), Err(Error::OverBudget));

    // A budget lowered below what was spent leaves nothing, not less than nothing.
    policy.budget = 50 * USDC;
    s.client.set_policy(&key, &policy);
    assert_eq!(s.client.remaining(&key), 0);
}

#[test]
fn switching_between_periods_keeps_storage_bounded_and_the_total_right() {
    let env = Env::default();
    let mut slices: Vec<Slice> = vec![&env];
    let mut now = 1_000_000;
    let mut sent = 0;
    for i in 0..500u64 {
        now += 40;
        record_spend(&mut slices, now, if i % 7 == 0 { 30 * DAY } else { 30 + i }, 1);
        sent += 1;
        assert!(slices.len() <= MAX_SLICES);
        assert_eq!(total(&slices), sent);
        assert!(slices.last_unchecked().end > now);
    }
}

#[test]
fn a_period_without_end_works() {
    let s = setup();
    let key = public_key(&s.env, &s.agent);
    let mut policy = s.client.agent(&key).unwrap().policy;
    policy.window_secs = u64::MAX;
    s.client.set_policy(&key, &policy);
    assert_eq!(pay(&s, 25 * USDC), Ok(()));
    s.env.ledger().set_timestamp(1_000_000 + 9_000 * DAY);
    assert_eq!(s.client.remaining(&key), 75 * USDC);
}

// ---------------------------------------------------------------- the wallet's cap

fn add_second(s: &Setup, seed: u8) -> SigningKey {
    let agent = SigningKey::from_bytes(&[seed; 32]);
    let policy = s.client.agent(&public_key(&s.env, &s.agent)).unwrap().policy;
    s.client.add_agent(&public_key(&s.env, &agent), &policy);
    agent
}

fn pay_with(s: &Setup, agent: &SigningKey, amount: i128) -> Result<(), Error> {
    check(s, agent, vec![&s.env, transfer(&s.env, &s.token, &s.wallet, &s.merchant, amount)])
}

fn cap(budget: i128) -> Option<WalletCap> {
    Some(WalletCap { budget, window_secs: 30 * DAY })
}

#[test]
fn the_cap_holds_across_agents() {
    let s = setup();
    let second = add_second(&s, 8);
    assert_eq!(s.client.wallet_remaining(&s.token), None);
    s.client.set_wallet_cap(&s.token, &cap(40 * USDC));

    assert_eq!(pay(&s, 25 * USDC), Ok(()));
    assert_eq!(pay_with(&s, &second, 16 * USDC), Err(Error::OverWalletCap));
    assert_eq!(pay_with(&s, &second, 15 * USDC), Ok(()));
    assert_eq!(pay(&s, 1), Err(Error::OverWalletCap));
    assert_eq!(s.client.wallet_remaining(&s.token), Some(0));
    // What an agent can still send is what the cap leaves it.
    assert_eq!(s.client.remaining(&public_key(&s.env, &second)), 0);

    s.env.ledger().set_timestamp(1_000_000 + 31 * DAY);
    assert_eq!(s.client.wallet_remaining(&s.token), Some(40 * USDC));
    assert_eq!(pay(&s, 25 * USDC), Ok(()));
}

#[test]
fn removing_and_adding_agents_does_not_reset_the_cap() {
    let s = setup();
    s.client.set_wallet_cap(&s.token, &cap(25 * USDC));
    assert_eq!(pay(&s, 25 * USDC), Ok(()));
    let second = add_second(&s, 8);
    s.client.remove_agent(&public_key(&s.env, &s.agent));
    assert_eq!(pay_with(&s, &second, 1), Err(Error::OverWalletCap));
    assert_eq!(s.client.wallet_remaining(&s.token), Some(0));
}

#[test]
fn approved_payments_count_toward_the_cap_and_may_go_over_it() {
    let s = setup();
    let key = public_key(&s.env, &s.agent);
    s.client.set_wallet_cap(&s.token, &cap(50 * USDC));

    // Over the per-payment limit, approved: counts toward the cap.
    s.client.approve_once(&key, &s.merchant, &(30 * USDC), &0);
    assert_eq!(pay(&s, 30 * USDC), Ok(()));
    assert_eq!(s.client.wallet_remaining(&s.token), Some(20 * USDC));
    // The agent's own budget is untouched, but the cap leaves it 20.
    assert_eq!(s.client.remaining(&key), 20 * USDC);

    // Only over the cap: an approval covers that too, once.
    assert_eq!(pay(&s, 25 * USDC), Err(Error::OverWalletCap));
    s.client.approve_once(&key, &s.merchant, &(25 * USDC), &0);
    assert_eq!(pay(&s, 25 * USDC), Ok(()));
    assert_eq!(s.client.wallet_remaining(&s.token), Some(0));
    assert_eq!(pay(&s, 1), Err(Error::OverWalletCap));
}

#[test]
fn changing_the_cap_keeps_the_count() {
    let s = setup();
    s.client.set_wallet_cap(&s.token, &cap(50 * USDC));
    assert_eq!(pay(&s, 25 * USDC), Ok(()));
    s.client.set_wallet_cap(&s.token, &cap(30 * USDC));
    assert_eq!(s.client.wallet_remaining(&s.token), Some(5 * USDC));
    s.client.set_wallet_cap(&s.token, &cap(10 * USDC));
    assert_eq!(s.client.wallet_remaining(&s.token), Some(0));

    // Removing the cap frees the agents; setting it again finds the old count.
    s.client.set_wallet_cap(&s.token, &None);
    assert_eq!(s.client.wallet_cap(&s.token), None);
    assert_eq!(pay(&s, 25 * USDC), Ok(()));
    s.client.set_wallet_cap(&s.token, &cap(30 * USDC));
    assert_eq!(s.client.wallet_remaining(&s.token), Some(5 * USDC));
}

#[test]
fn the_cap_is_per_token_and_must_make_sense() {
    let s = setup();
    let other = s.env.register_stellar_asset_contract_v2(Address::generate(&s.env)).address();
    s.client.set_wallet_cap(&other, &cap(1));
    assert_eq!(pay(&s, 25 * USDC), Ok(()));
    for bad in [WalletCap { budget: 0, window_secs: DAY }, WalletCap { budget: USDC, window_secs: 0 }] {
        assert_eq!(s.client.try_set_wallet_cap(&s.token, &Some(bad)), Err(Ok(Error::InvalidPolicy)));
    }
}

#[test]
fn several_transfers_in_one_authorization_count_together_toward_the_cap() {
    let s = setup();
    s.client.set_wallet_cap(&s.token, &cap(40 * USDC));
    let t = |amount| transfer(&s.env, &s.token, &s.wallet, &s.merchant, amount);
    assert_eq!(check(&s, &s.agent, vec![&s.env, t(25 * USDC), t(20 * USDC)]), Err(Error::OverWalletCap));
    assert_eq!(s.client.wallet_remaining(&s.token), Some(40 * USDC));
    assert_eq!(check(&s, &s.agent, vec![&s.env, t(25 * USDC), t(15 * USDC)]), Ok(()));
    assert_eq!(s.client.wallet_remaining(&s.token), Some(0));
}

#[test]
fn an_enormous_amount_is_refused_and_not_a_crash() {
    let s = setup();
    s.client.set_wallet_cap(&s.token, &cap(40 * USDC));
    assert_eq!(pay(&s, i128::MAX), Err(Error::OverPerTxLimit));
}

#[test]
fn the_version_tells_new_wallets_from_old_ones() {
    assert_eq!(setup().client.version(), 2);
}
