//! Charge AI agents per request. Unpaid requests get `402 Payment Required` with what to pay; paid
//! ones are settled through the Oryne facilitator (in about 5 seconds, final, no chargebacks)
//! before your handler runs. Any x402 client can pay, not only Oryne agents.
//!
//! [`Paywall::handle`] decides what a request owes, for any web framework:
//!
//! ```no_run
//! # async fn demo(url: &str, x_payment: Option<&str>) -> Result<(), oryne::Error> {
//! let paywall = oryne::Paywall::builder("G…your Stellar address", "https://testnet-apiv1.oryne.org/v1/x402").build()?;
//! let result = paywall.handle("0.05", url, x_payment, Some("Search results")).await?;
//! if !result.paid {
//!     // answer result.status (402) with result.body as JSON; send result.receipt as X-PAYMENT-RESPONSE if set
//! }
//! # Ok(())
//! # }
//! ```

use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use crate::payment::{decode_header, encode_header, PaymentRequirements, SettleResponse, SCHEME, X402_VERSION};
use crate::units::{to_base_units_with, DECIMALS};
use crate::Error;

#[derive(Clone)]
struct Net {
    network: String,
    asset: String,
    decimals: u32,
}

struct Inner {
    pay_to: String,
    facilitator: String,
    http: reqwest::Client,
    resolved: Mutex<Option<Net>>,
}

/// Decides what a request owes and whether it has paid. Cheap to clone and safe to share.
#[derive(Clone)]
pub struct Paywall {
    inner: Arc<Inner>,
}

/// Options for a [`Paywall`].
pub struct PaywallBuilder {
    pay_to: String,
    facilitator: String,
    net: Option<Net>,
    http: Option<reqwest::Client>,
}

/// What to do with a request.
#[derive(Clone, Debug)]
pub struct PaywallResult {
    /// Let the request through. Otherwise answer `status` (402) with `body`.
    pub paid: bool,
    /// The status to answer with.
    pub status: u16,
    /// The JSON to answer with, when not paid.
    pub body: Option<Value>,
    /// When set, goes in the `X-PAYMENT-RESPONSE` header either way.
    pub receipt: Option<String>,
    /// The facilitator's answer, when a payment was attempted.
    pub settlement: Option<SettleResponse>,
}

impl PaywallBuilder {
    /// With `asset`, skips asking the facilitator's API which network and token it uses.
    pub fn network(mut self, network: impl Into<String>, asset: impl Into<String>) -> Self {
        self.net = Some(Net { network: network.into(), asset: asset.into(), decimals: DECIMALS });
        self
    }

    /// The asset's decimals. Defaults to 7. Only used with [`PaywallBuilder::network`].
    pub fn decimals(mut self, decimals: u32) -> Self {
        if let Some(net) = &mut self.net {
            net.decimals = decimals;
        }
        self
    }

    /// The HTTP client to use.
    pub fn http_client(mut self, client: reqwest::Client) -> Self {
        self.http = Some(client);
        self
    }

    /// Makes the paywall.
    pub fn build(self) -> Result<Paywall, Error> {
        if self.pay_to.is_empty() || self.facilitator.is_empty() {
            return Err(Error::Invalid("pay_to and facilitator are required".into()));
        }
        let http = match self.http {
            Some(client) => client,
            None => reqwest::Client::builder().timeout(Duration::from_secs(60)).build()?,
        };
        Ok(Paywall {
            inner: Arc::new(Inner {
                pay_to: self.pay_to,
                facilitator: self.facilitator.trim_end_matches('/').to_string(),
                http,
                resolved: Mutex::new(self.net),
            }),
        })
    }
}

impl Paywall {
    /// Starts a paywall for your address. A `G...` account needs a trustline to the token.
    /// `facilitator` is the Oryne facilitator, e.g. `https://testnet-apiv1.oryne.org/v1/x402`.
    pub fn builder(pay_to: impl Into<String>, facilitator: impl Into<String>) -> PaywallBuilder {
        PaywallBuilder { pay_to: pay_to.into(), facilitator: facilitator.into(), net: None, http: None }
    }

    async fn network(&self) -> Result<Net, Error> {
        if let Some(net) = self.inner.resolved.lock().expect("network lock").clone() {
            return Ok(net);
        }
        let facilitator = url::Url::parse(&self.inner.facilitator).map_err(|e| Error::Invalid(e.to_string()))?;
        let mut info = facilitator.clone();
        info.set_path("/v1/info");
        info.set_query(None);
        // Asked again after a failure: a facilitator that was briefly down shouldn't fail forever.
        let response = self
            .inner
            .http
            .get(info)
            .send()
            .await
            .map_err(|e| Error::Http(format!("The facilitator is unreachable: {e}")))?;
        if response.status().as_u16() >= 400 {
            return Err(Error::Other(format!("Facilitator info answered {}", response.status().as_u16())));
        }
        let data: Value = response.json().await?;
        let decimals = data.get("tokenDecimals").and_then(Value::as_u64).filter(|d| *d > 0).map_or(DECIMALS, |d| d as u32);
        let net = Net {
            network: data.get("network").and_then(Value::as_str).unwrap_or_default().to_string(),
            asset: data.get("token").and_then(Value::as_str).unwrap_or_default().to_string(),
            decimals,
        };
        *self.inner.resolved.lock().expect("network lock") = Some(net.clone());
        Ok(net)
    }

    /// The payment a request to `resource` must make, as in a 402's `accepts`.
    pub async fn requirements(
        &self,
        price: &str,
        resource: &str,
        description: Option<&str>,
    ) -> Result<PaymentRequirements, Error> {
        let net = self.network().await?;
        Ok(PaymentRequirements {
            scheme: SCHEME.to_string(),
            network: net.network,
            asset: net.asset,
            max_amount_required: to_base_units_with(price, net.decimals)?.to_string(),
            pay_to: self.inner.pay_to.clone(),
            resource: Some(resource.to_string()),
            description: description.filter(|d| !d.is_empty()).map(str::to_string),
            facilitator: Some(self.inner.facilitator.clone()),
            max_timeout_seconds: Some(60),
        })
    }

    /// Settles a payment through the facilitator. It never fails for a bad payment: it says why.
    pub async fn settle(&self, payment_header: &str, required: &PaymentRequirements) -> SettleResponse {
        let Ok(payload) = decode_header::<Value>(payment_header) else {
            return SettleResponse::failure("Malformed X-PAYMENT header");
        };
        let sent = self
            .inner
            .http
            .post(format!("{}/settle", self.inner.facilitator))
            .json(&json!({ "paymentPayload": payload, "paymentRequirements": required }))
            .send()
            .await;
        let response = match sent {
            Ok(response) => response,
            Err(error) => return SettleResponse::failure(format!("Facilitator unreachable: {error}")),
        };
        if response.status().as_u16() >= 400 {
            return SettleResponse::failure(format!("Facilitator {}", response.status().as_u16()));
        }
        response
            .json::<SettleResponse>()
            .await
            .unwrap_or_else(|_| SettleResponse::failure("Facilitator sent an unreadable answer"))
    }

    /// Handles one request: a 402 with what to pay, or paid (settled) and let through.
    ///
    /// Fails only when the paywall itself can't work (the facilitator's network can't be found out).
    pub async fn handle(
        &self,
        price: &str,
        url: &str,
        payment_header: Option<&str>,
        description: Option<&str>,
    ) -> Result<PaywallResult, Error> {
        let required = self.requirements(price, url, description).await?;
        let challenge = |reason: &str| json!({ "x402Version": X402_VERSION, "error": reason, "accepts": [required] });
        let Some(header) = payment_header.filter(|h| !h.is_empty()) else {
            return Ok(PaywallResult {
                paid: false,
                status: 402,
                body: Some(challenge("Payment required")),
                receipt: None,
                settlement: None,
            });
        };
        let settlement = self.settle(header, &required).await;
        let receipt = encode_header(&settlement)?;
        if !settlement.success {
            let reason = settlement.error_reason.clone().filter(|r| !r.is_empty()).unwrap_or_else(|| "Payment was not accepted".into());
            return Ok(PaywallResult {
                paid: false,
                status: 402,
                body: Some(challenge(&reason)),
                receipt: Some(receipt),
                settlement: Some(settlement),
            });
        }
        Ok(PaywallResult { paid: true, status: 200, body: None, receipt: Some(receipt), settlement: Some(settlement) })
    }
}
