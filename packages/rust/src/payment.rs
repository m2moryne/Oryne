//! The payment format Oryne speaks, modelled on x402.
//!
//! 1. A service answers `402 Payment Required` with payment requirements.
//! 2. The agent signs a Soroban authorization entry for `token.transfer(from = its wallet,
//!    to = payTo, amount)` with its own key and retries with the `X-PAYMENT` header.
//! 3. The service hands the payload to a facilitator, which submits the transfer. The wallet
//!    contract's `__check_auth` enforces the mandate.
//!
//! The agent's key never leaves the agent, and the facilitator can't change the payee or amount:
//! they are inside what the agent signed.

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::{de::DeserializeOwned, Deserialize, Serialize};

use crate::keys::{Address, Keypair};
use crate::rpc::Rpc;
use crate::{xdr, Error};

/// The header an agent sends with a payment.
pub const PAYMENT_HEADER: &str = "X-PAYMENT";
/// The header a service answers a payment with.
pub const PAYMENT_RESPONSE_HEADER: &str = "X-PAYMENT-RESPONSE";
pub(crate) const X402_VERSION: u32 = 1;
pub(crate) const SCHEME: &str = "exact";
/// How long a signed payment stays valid, in ledgers (about 5 seconds each).
pub(crate) const VALID_FOR_LEDGERS: i64 = 24;

/// What a service asks for, as in a 402's `accepts`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaymentRequirements {
    /// Always `exact`.
    pub scheme: String,
    /// `stellar-testnet` or `stellar-mainnet`.
    pub network: String,
    /// The token contract ID.
    pub asset: String,
    /// In base units, as a decimal string.
    pub max_amount_required: String,
    /// Who gets paid.
    pub pay_to: String,
    /// The address being paid for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resource: Option<String>,
    /// What it is, for the payer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// Where the service settles payments.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub facilitator: Option<String>,
    /// How long the payment stays valid for the service.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_timeout_seconds: Option<u32>,
}

/// The facilitator's answer, sent back in `X-PAYMENT-RESPONSE`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettleResponse {
    /// Whether the payment settled.
    #[serde(default)]
    pub success: bool,
    /// The transaction hash when settled.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transaction: Option<String>,
    /// The ledger it settled in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ledger: Option<i64>,
    /// The paying wallet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub payer: Option<String>,
    /// A contract error name or another reason when not settled.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_reason: Option<String>,
}

impl SettleResponse {
    pub(crate) fn failure(reason: impl Into<String>) -> Self {
        Self { error_reason: Some(reason.into()), ..Self::default() }
    }
}

/// Encodes a value as a base64 JSON header.
pub fn encode_header<T: Serialize>(value: &T) -> Result<String, Error> {
    let json = serde_json::to_vec(value).map_err(|e| Error::Other(e.to_string()))?;
    Ok(B64.encode(json))
}

/// Decodes a base64 JSON header.
pub fn decode_header<T: DeserializeOwned>(header: &str) -> Result<T, Error> {
    let raw = B64.decode(header).map_err(|_| Error::Invalid("Not a valid payment header".into()))?;
    serde_json::from_slice(&raw).map_err(|_| Error::Invalid("Not a valid payment header".into()))
}

/// Builds the transfer, simulates it to get the authorization entry the wallet must sign, and
/// signs it with the agent key. `simulation_source` is any funded account; it pays for nothing.
pub(crate) async fn sign_payment(
    rpc: &Rpc,
    passphrase: &str,
    agent: &Keypair,
    wallet: &str,
    requirements: &PaymentRequirements,
    simulation_source: &str,
) -> Result<serde_json::Value, Error> {
    let amount: i64 = requirements
        .max_amount_required
        .parse()
        .ok()
        .filter(|amount| *amount > 0)
        .ok_or_else(|| Error::Other("The service asked for an invalid amount".into()))?;

    let sequence = rpc.account_sequence(simulation_source).await?;
    let latest = rpc.latest_ledger().await?;
    let max_time = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64)
        + 120;
    let tx = xdr::transfer_transaction(
        simulation_source,
        sequence,
        &requirements.asset,
        wallet,
        &requirements.pay_to,
        amount,
        max_time,
    )?;
    let wallet_address = Address::parse(wallet)?;
    for encoded in rpc.simulate(&tx).await? {
        let Ok(entry) = xdr::parse_auth_entry(&encoded) else { continue };
        if entry.address != wallet_address {
            continue;
        }
        let valid_until = u32::try_from(latest + VALID_FOR_LEDGERS)
            .map_err(|_| Error::Other("The ledger number is out of range".into()))?;
        let signed = xdr::sign_auth_entry(&encoded, agent, valid_until, passphrase)?;
        return Ok(serde_json::json!({
            "x402Version": X402_VERSION,
            "scheme": SCHEME,
            "network": requirements.network,
            "payload": { "from": wallet, "authorization": signed },
        }));
    }
    Err(Error::Other("The transfer did not ask the wallet for authorization".into()))
}
