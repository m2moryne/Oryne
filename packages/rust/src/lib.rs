//! Give an AI agent a wallet it can spend from, with limits it cannot break.
//!
//! An [`Agent`] works like an HTTP client. When a service answers `402 Payment Required` (x402),
//! it pays in USDC from the agent's Oryne wallet on Stellar and retries. The wallet's smart
//! contract checks every payment against the mandate the owner set: per-payment limit, budget,
//! allowed payees and expiry.
//!
//! ```no_run
//! # async fn demo() -> Result<(), oryne::Error> {
//! let agent = oryne::Agent::builder(std::env::var("ORYNE_AGENT_SECRET").unwrap()).build()?;
//! let response = agent.get("https://demo.oryne.org/quote").await?;
//! println!("{}", response.text());
//! # Ok(())
//! # }
//! ```
//!
//! To let your users pay from their own wallets, see [`connect_with_oryne`]. To charge agents for
//! your own API, see [`Paywall`].
//!
//! The crate signs Soroban authorization entries itself, with a small hand-written slice of Stellar
//! XDR, so it needs no Stellar SDK.

mod agent;
mod connect;
mod error;
mod keys;
mod merchant;
mod payment;
mod rpc;
mod units;
mod xdr;

pub use agent::{
    Agent, AgentBuilder, AgentInfo, AgentRecord, Approval, BeforePay, FetchOptions, OnPayment, PayeeRule, PaymentCheck,
    PaymentEvent, PaymentEventKind, Response, DEFAULT_API_URL,
};
pub use connect::{
    complete_connection, connect_with_oryne, parse_connect_callback, ConnectOptions, ConnectResult, ConnectedAgent,
    Connection, DEFAULT_DASHBOARD_URL,
};
pub use error::{contract_error_name, Error, PaymentRefused, RefusalSource};
pub use keys::{is_address, Keypair};
pub use merchant::{Paywall, PaywallBuilder, PaywallResult};
pub use payment::{
    decode_header, encode_header, PaymentRequirements, SettleResponse, PAYMENT_HEADER, PAYMENT_RESPONSE_HEADER,
};
pub use units::{from_base_units, from_base_units_with, to_base_units, to_base_units_with, DECIMALS};

#[cfg(test)]
mod conformance;
