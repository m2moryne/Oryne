//! "Connect with Oryne", for apps. Your app makes an agent key of its own and sends the user to
//! Oryne to approve it with limits. The user signs it onto their wallet; the contract enforces the
//! limits. You never see their money or their keys, and they can pause or remove your app at any
//! time.
//!
//! ```no_run
//! # async fn demo(callback_url: &str) -> Result<(), oryne::Error> {
//! use oryne::{complete_connection, connect_with_oryne, ConnectOptions};
//!
//! let c = connect_with_oryne(ConnectOptions::new("app_…", "https://yourapp.com/oryne/callback", "2", "50"))?;
//! // store c.secret and c.state for this user, then redirect them to c.url
//! // ...they approve, and Oryne sends them to the redirect address
//! let connected = complete_connection(callback_url, &c.state, &c.secret, None)?;
//! let response = connected.agent.get("https://paid.example.com/data").await?;
//! # let _ = response; Ok(())
//! # }
//! ```

use crate::agent::Agent;
use crate::keys::Keypair;
use crate::units::to_base_units;
use crate::Error;

/// Where users approve connections.
pub const DEFAULT_DASHBOARD_URL: &str = "https://pay.oryne.org";

/// The connection an app asks for.
#[derive(Clone, Debug, Default)]
pub struct ConnectOptions {
    /// Your app's client ID, from the developer console under Apps.
    pub client_id: String,
    /// Where Oryne sends the user afterwards; one of the addresses registered for the app.
    pub redirect_uri: String,
    /// The most the app can pay in one payment, in USDC.
    pub per_tx: String,
    /// The most the app can pay per period, in USDC.
    pub budget: String,
    /// The period for the budget, in days. `None` means 30.
    pub window_days: Option<f64>,
    /// The Stellar addresses the app may pay. Empty allows any service.
    pub payees: Vec<String>,
    /// Unix time (seconds) when the connection stops working. `None` for no end date.
    pub expires_at: Option<u64>,
    /// What to call this connection in the user's dashboard. Defaults to your app's name.
    pub name: Option<String>,
    /// An unguessable value you keep per user and check on return. Made for you if `None`.
    pub state: Option<String>,
    /// Reuse a key you already made, instead of a new one.
    pub secret: Option<String>,
    /// Defaults to [`DEFAULT_DASHBOARD_URL`].
    pub dashboard_url: Option<String>,
}

impl ConnectOptions {
    /// The required options, with defaults for the rest.
    pub fn new(
        client_id: impl Into<String>,
        redirect_uri: impl Into<String>,
        per_tx: impl Into<String>,
        budget: impl Into<String>,
    ) -> Self {
        Self {
            client_id: client_id.into(),
            redirect_uri: redirect_uri.into(),
            per_tx: per_tx.into(),
            budget: budget.into(),
            ..Self::default()
        }
    }
}

/// A started connection.
#[derive(Clone, Debug)]
pub struct Connection {
    /// Where to send the user.
    pub url: String,
    /// The new agent's secret key. Keep it server-side, per user; it is not stored anywhere else.
    pub secret: String,
    /// The agent's `G...` key.
    pub public_key: String,
    /// Keep this and pass it to [`complete_connection`] to check the user came back from your request.
    pub state: String,
}

/// What Oryne returns when the user approved.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConnectResult {
    /// The user's wallet (`C...`).
    pub wallet: String,
    /// The agent key that was connected (`G...`).
    pub agent: String,
    /// The transaction that added it, when Oryne reports it.
    pub tx: Option<String>,
}

/// An [`Agent`] connected to a user's wallet.
#[derive(Clone)]
pub struct ConnectedAgent {
    /// Pays from the user's wallet, inside the limits they approved.
    pub agent: Agent,
    /// The user's wallet (`C...`).
    pub wallet: String,
}

fn positive(value: &str, field: &str) -> Result<i64, Error> {
    to_base_units(value.trim())
        .ok()
        .filter(|units| *units > 0)
        .ok_or_else(|| Error::Invalid(format!("{field} must be a positive amount like \"2\" or \"0.5\"")))
}

/// Starts a connection: makes the agent key and the address to send the user to.
pub fn connect_with_oryne(options: ConnectOptions) -> Result<Connection, Error> {
    if options.client_id.is_empty() {
        return Err(Error::Invalid("client_id is required".into()));
    }
    if options.redirect_uri.is_empty() {
        return Err(Error::Invalid("redirect_uri is required".into()));
    }
    let per_tx = positive(&options.per_tx, "per_tx")?;
    let budget = positive(&options.budget, "budget")?;
    if per_tx > budget {
        return Err(Error::Invalid("per_tx cannot exceed budget".into()));
    }
    let window_days = options.window_days.unwrap_or(30.0);
    if window_days <= 0.0 {
        return Err(Error::Invalid("window_days must be positive".into()));
    }
    let key = match &options.secret {
        Some(secret) => Keypair::from_secret(secret)?,
        None => Keypair::random()?,
    };
    let state = match options.state.filter(|s| !s.is_empty()) {
        Some(state) => state,
        None => {
            let mut random = [0u8; 16];
            getrandom::getrandom(&mut random).map_err(|e| Error::Other(format!("No randomness available: {e}")))?;
            random.iter().map(|b| format!("{b:02x}")).collect()
        }
    };

    let mut url = url::Url::parse(options.dashboard_url.as_deref().unwrap_or(DEFAULT_DASHBOARD_URL))
        .map_err(|e| Error::Invalid(format!("dashboard_url: {e}")))?;
    url.set_path("/app/connect");
    url.set_query(None);
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("client_id", &options.client_id);
        query.append_pair("redirect_uri", &options.redirect_uri);
        query.append_pair("agent", &key.public_key());
        query.append_pair("per_tx", options.per_tx.trim());
        query.append_pair("budget", options.budget.trim());
        query.append_pair("window_days", &format!("{window_days}"));
        if !options.payees.is_empty() {
            query.append_pair("payees", &options.payees.join(","));
        }
        if let Some(expires) = options.expires_at.filter(|e| *e > 0) {
            query.append_pair("expires", &expires.to_string());
        }
        if let Some(name) = options.name.as_deref().filter(|n| !n.is_empty()) {
            query.append_pair("name", name);
        }
        query.append_pair("state", &state);
    }
    Ok(Connection { url: url.to_string(), secret: key.secret(), public_key: key.public_key(), state })
}

fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Reads the address the user was sent back to.
///
/// Returns [`Error::Connect`] if they declined and [`Error::StateMismatch`] if `expected_state` is
/// not what came back, which means the request didn't start from your app.
pub fn parse_connect_callback(callback_url: &str, expected_state: &str) -> Result<ConnectResult, Error> {
    let url = url::Url::parse(callback_url).map_err(|e| Error::Invalid(format!("callback_url: {e}")))?;
    let get = |name: &str| url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned());
    if expected_state.is_empty() || !same(&get("state").unwrap_or_default(), expected_state) {
        return Err(Error::StateMismatch);
    }
    if let Some(code) = get("error").filter(|e| !e.is_empty()) {
        return Err(Error::Connect { code });
    }
    match (get("wallet").filter(|w| !w.is_empty()), get("agent").filter(|a| !a.is_empty())) {
        (Some(wallet), Some(agent)) => Ok(ConnectResult { wallet, agent, tx: get("tx").filter(|t| !t.is_empty()) }),
        _ => Err(Error::Connect { code: "invalid_response".into() }),
    }
}

/// Finishes a connection and returns an agent that pays from the user's wallet, inside the limits
/// they approved. `secret` must be the one from [`connect_with_oryne`] for this user.
pub fn complete_connection(
    callback_url: &str,
    state: &str,
    secret: &str,
    api_url: Option<&str>,
) -> Result<ConnectedAgent, Error> {
    let result = parse_connect_callback(callback_url, state)?;
    let mut builder = Agent::builder(secret);
    if let Some(api_url) = api_url {
        builder = builder.api_url(api_url);
    }
    let agent = builder.build()?;
    if agent.public_key() != result.agent {
        return Err(Error::Other("The secret does not belong to the connected agent".into()));
    }
    Ok(ConnectedAgent { agent, wallet: result.wallet })
}
