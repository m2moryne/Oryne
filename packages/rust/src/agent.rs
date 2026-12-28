//! An Oryne agent: an HTTP client that pays `402 Payment Required` from the agent's wallet.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::keys::Keypair;
use crate::payment::{
    decode_header, encode_header, sign_payment, PaymentRequirements, SettleResponse, PAYMENT_HEADER,
    PAYMENT_RESPONSE_HEADER, SCHEME,
};
use crate::rpc::Rpc;
use crate::units::{from_base_units, to_base_units};
use crate::{Error, PaymentRefused, RefusalSource};

/// The hosted Oryne API (Stellar testnet).
pub const DEFAULT_API_URL: &str = "https://testnet-apiv1.oryne.org";

const DIRECTORY_TTL: Duration = Duration::from_secs(300);

/// Who the agent may pay. The wallet contract is the hard limit and refuses anything outside the
/// mandate; these checks sit in front of it and decide whether the agent should agree to a 402 at
/// all.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum PayeeRule {
    /// Whoever the service names. The wallet's on-chain payee list still applies.
    #[default]
    Any,
    /// Only services listed in the Oryne directory, and only at the address their listing gives for
    /// that host.
    Directory,
    /// Only these Stellar addresses.
    Only(Vec<String>),
}

/// A payment the agent is about to sign.
#[derive(Clone, Debug)]
pub struct PaymentCheck {
    /// The address that answered 402, after any redirects.
    pub url: String,
    /// What the service asked for.
    pub requirements: PaymentRequirements,
    /// In token units, e.g. `"0.05"`.
    pub amount: String,
}

/// A payment as it progresses.
#[derive(Clone, Debug)]
pub struct PaymentEvent {
    /// `paying`, `paid` or `refused`.
    pub kind: PaymentEventKind,
    /// In token units.
    pub amount: String,
    /// What the service asked for.
    pub requirements: PaymentRequirements,
    /// The facilitator's answer, when there is one.
    pub settlement: Option<SettleResponse>,
    /// Why, for a refusal.
    pub reason: Option<String>,
    /// Who refused, for a refusal.
    pub source: Option<RefusalSource>,
}

/// The stages of a payment.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PaymentEventKind {
    /// The agent is signing and sending the payment.
    Paying,
    /// The service accepted it.
    Paid,
    /// The payment was not made.
    Refused,
}

/// The last say before signing: return `None` to pay, or the reason to refuse.
pub type BeforePay = Arc<dyn Fn(&PaymentCheck) -> Option<String> + Send + Sync>;
/// Told as payments progress.
pub type OnPayment = Arc<dyn Fn(&PaymentEvent) + Send + Sync>;

/// The agent, its wallet, its limits and what it has left.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentInfo {
    /// The agent's own record.
    pub agent: AgentRecord,
    /// `stellar-testnet` or `stellar-mainnet`.
    pub network: String,
    /// Stellar RPC address.
    pub rpc_url: String,
    /// The network passphrase.
    pub network_passphrase: String,
    /// The token contract.
    pub token: String,
    /// A funded account used to simulate payments.
    pub simulation_source: String,
    /// The wallet's balance.
    #[serde(default)]
    pub wallet_balance: String,
}

/// An agent as the API describes it.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRecord {
    /// The agent's `G...` key.
    pub public_key: String,
    /// The wallet it pays from (`C...`).
    pub wallet: String,
    /// Its name.
    #[serde(default)]
    pub name: String,
    /// `active` or `paused`.
    #[serde(default)]
    pub status: String,
    /// Most per payment.
    #[serde(default)]
    pub per_tx: String,
    /// Most per period.
    #[serde(default)]
    pub budget: String,
    /// What is left of the budget.
    #[serde(default)]
    pub remaining: Option<String>,
}

/// A payment the owner is asked to allow beyond the agent's mandate.
#[derive(Clone, Debug, Deserialize)]
pub struct Approval {
    /// The approval's ID.
    pub id: String,
    /// `pending`, `approved`, `declined`, `expired` or `used`.
    pub status: String,
    /// In token units.
    #[serde(default)]
    pub amount: String,
    /// Who would be paid.
    #[serde(default)]
    pub payee: String,
    /// What it is for.
    #[serde(default)]
    pub description: String,
}

/// An HTTP answer, read in full.
#[derive(Clone, Debug)]
pub struct Response {
    status: u16,
    headers: HeaderMap,
    body: Vec<u8>,
    url: String,
}

impl Response {
    async fn buffer(response: reqwest::Response) -> Result<Self, Error> {
        let status = response.status().as_u16();
        let headers = response.headers().clone();
        let url = response.url().to_string();
        let body = response.bytes().await?.to_vec();
        Ok(Self { status, headers, body, url })
    }

    /// The HTTP status.
    pub fn status(&self) -> u16 {
        self.status
    }

    /// A header's value.
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name).and_then(|v| v.to_str().ok())
    }

    /// The body.
    pub fn bytes(&self) -> &[u8] {
        &self.body
    }

    /// The body as text.
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }

    /// The body as JSON.
    pub fn json<T: serde::de::DeserializeOwned>(&self) -> Result<T, Error> {
        serde_json::from_slice(&self.body).map_err(|e| Error::Other(format!("The answer is not the JSON expected: {e}")))
    }

    /// The address that answered, after any redirects.
    pub fn url(&self) -> &str {
        &self.url
    }
}

/// Changes how one request pays.
#[derive(Clone, Default)]
pub struct FetchOptions {
    /// Refuse to pay more than this for this request, in token units, e.g. `"0.10"`.
    pub max_price: Option<String>,
    /// Told about this request's payment, as well as the agent's own hook.
    pub on_payment: Option<OnPayment>,
}

#[derive(Clone, Deserialize)]
struct Listing {
    #[serde(default)]
    url: String,
    #[serde(rename = "payTo", default)]
    pay_to: String,
}

struct Inner {
    keypair: Keypair,
    api_url: String,
    max_per_request: Option<i64>,
    payees: PayeeRule,
    before_pay: Option<BeforePay>,
    on_payment: Option<OnPayment>,
    http: reqwest::Client,
    info: Mutex<Option<AgentInfo>>,
    listings: Mutex<HashMap<String, (Instant, Vec<Listing>)>>,
}

/// An Oryne agent. Cheap to clone and safe to share between tasks.
#[derive(Clone)]
pub struct Agent {
    inner: Arc<Inner>,
}

/// Options for an [`Agent`].
pub struct AgentBuilder {
    secret: String,
    api_url: Option<String>,
    max_per_request: Option<String>,
    payees: PayeeRule,
    before_pay: Option<BeforePay>,
    on_payment: Option<OnPayment>,
    http: Option<reqwest::Client>,
}

impl AgentBuilder {
    /// The Oryne API. Defaults to `ORYNE_API_URL`, then the hosted testnet API.
    pub fn api_url(mut self, url: impl Into<String>) -> Self {
        self.api_url = Some(url.into());
        self
    }

    /// The most this client pays for one request, whatever a service asks, in token units, e.g. `"1"`.
    pub fn max_per_request(mut self, amount: impl Into<String>) -> Self {
        self.max_per_request = Some(amount.into());
        self
    }

    /// Who the agent may pay. Defaults to anyone.
    pub fn payees(mut self, rule: PayeeRule) -> Self {
        self.payees = rule;
        self
    }

    /// The last say before signing: return `None` to pay, or the reason to refuse.
    pub fn before_pay(mut self, hook: impl Fn(&PaymentCheck) -> Option<String> + Send + Sync + 'static) -> Self {
        self.before_pay = Some(Arc::new(hook));
        self
    }

    /// Told as payments progress.
    pub fn on_payment(mut self, hook: impl Fn(&PaymentEvent) + Send + Sync + 'static) -> Self {
        self.on_payment = Some(Arc::new(hook));
        self
    }

    /// The HTTP client to use, for your own timeouts, proxy or TLS settings.
    pub fn http_client(mut self, client: reqwest::Client) -> Self {
        self.http = Some(client);
        self
    }

    /// Makes the agent.
    pub fn build(self) -> Result<Agent, Error> {
        let keypair = Keypair::from_secret(&self.secret)?;
        let api_url = self
            .api_url
            .or_else(|| std::env::var("ORYNE_API_URL").ok().filter(|v| !v.is_empty()))
            .unwrap_or_else(|| DEFAULT_API_URL.to_string());
        let http = match self.http {
            Some(client) => client,
            None => reqwest::Client::builder().timeout(Duration::from_secs(60)).build()?,
        };
        Ok(Agent {
            inner: Arc::new(Inner {
                keypair,
                api_url: api_url.trim_end_matches('/').to_string(),
                max_per_request: self.max_per_request.as_deref().map(to_base_units).transpose()?,
                payees: self.payees,
                before_pay: self.before_pay,
                on_payment: self.on_payment,
                http,
                info: Mutex::new(None),
                listings: Mutex::new(HashMap::new()),
            }),
        })
    }
}

/// The signed header the API checks: the agent signs the method, path and time.
pub(crate) fn api_auth_header(key: &Keypair, method: &str, pathname: &str, timestamp: i64) -> String {
    let message = format!("oryne-agent\n{method}\n{pathname}\n{timestamp}");
    format!("{}.{}.{}", key.public_key(), timestamp, B64.encode(key.sign(message.as_bytes())))
}

fn origin_of(raw: &str) -> Option<String> {
    let url = url::Url::parse(raw).ok()?;
    let host = url.host_str()?;
    let host = if host.contains(':') && !host.starts_with('[') { format!("[{host}]") } else { host.to_string() };
    let port = url.port().map(|p| format!(":{p}")).unwrap_or_default();
    Some(format!("{}://{host}{port}", url.scheme()))
}

fn short(address: &str) -> String {
    if address.chars().count() <= 8 {
        return address.to_string();
    }
    let head: String = address.chars().take(4).collect();
    let tail: String = address.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect();
    format!("{head}…{tail}")
}

impl Agent {
    /// Starts making an agent from its secret key (`S...`).
    pub fn builder(secret: impl Into<String>) -> AgentBuilder {
        AgentBuilder {
            secret: secret.into(),
            api_url: None,
            max_per_request: None,
            payees: PayeeRule::Any,
            before_pay: None,
            on_payment: None,
            http: None,
        }
    }

    /// The agent's `G...` address.
    pub fn public_key(&self) -> String {
        self.inner.keypair.public_key()
    }

    /// The HTTP client the agent uses, for building requests to send with [`Agent::send`].
    pub fn http(&self) -> &reqwest::Client {
        &self.inner.http
    }

    // ------------------------------------------------------------------ Oryne API

    /// Calls the Oryne agent API; each request is signed with the agent key.
    pub async fn api(&self, method: &str, path: &str, body: Option<Value>) -> Result<Value, Error> {
        let target = format!("{}/v1/agent{path}", self.inner.api_url);
        let pathname = url::Url::parse(&target).map_err(|e| Error::Invalid(e.to_string()))?.path().to_string();
        let timestamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_secs() as i64);
        let method_name = method.to_uppercase();
        let method_parsed = reqwest::Method::from_bytes(method_name.as_bytes()).map_err(|e| Error::Invalid(e.to_string()))?;
        let mut request = self
            .inner
            .http
            .request(method_parsed, &target)
            .header("x-oryne-agent", api_auth_header(&self.inner.keypair, &method_name, &pathname, timestamp));
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request.send().await?;
        let status = response.status().as_u16();
        let data: Value = response.json().await.unwrap_or(Value::Null);
        if status >= 400 {
            let message = data
                .get("error")
                .and_then(Value::as_str)
                .map_or_else(|| format!("Oryne API {status}"), str::to_string);
            return Err(Error::Api { message, status });
        }
        Ok(data)
    }

    /// The agent, its wallet, its limits and what it has left. Cached after the first call.
    pub async fn me(&self, refresh: bool) -> Result<AgentInfo, Error> {
        if !refresh {
            if let Some(info) = self.inner.info.lock().expect("info lock").clone() {
                return Ok(info);
            }
        }
        let info: AgentInfo = serde_json::from_value(self.api("GET", "", None).await?)
            .map_err(|e| Error::Other(format!("Unexpected answer from the Oryne API: {e}")))?;
        *self.inner.info.lock().expect("info lock") = Some(info.clone());
        Ok(info)
    }

    async fn directory(&self, origin: &str) -> Result<Vec<Listing>, Error> {
        if let Some((at, listings)) = self.inner.listings.lock().expect("listings lock").get(origin) {
            if at.elapsed() < DIRECTORY_TTL {
                return Ok(listings.clone());
            }
        }
        let host = origin.split_once("://").map_or(origin, |(_, host)| host);
        let response = self
            .inner
            .http
            .get(format!("{}/v1/services", self.inner.api_url))
            .query(&[("host", host)])
            .send()
            .await?;
        if response.status().as_u16() >= 400 {
            return Err(Error::Api {
                message: format!("directory answered {}", response.status().as_u16()),
                status: response.status().as_u16(),
            });
        }
        let data: Value = response.json().await?;
        let listings: Vec<Listing> = data
            .get("services")
            .cloned()
            .and_then(|services| serde_json::from_value(services).ok())
            .unwrap_or_default();
        self.inner
            .listings
            .lock()
            .expect("listings lock")
            .insert(origin.to_string(), (Instant::now(), listings.clone()));
        Ok(listings)
    }

    // ------------------------------------------------------------------ paying

    /// A GET that pays a 402 from the agent's wallet.
    pub async fn get(&self, url: &str) -> Result<Response, Error> {
        let request = self.inner.http.get(url).build()?;
        self.send(request).await
    }

    /// Sends a request, paying a 402 from the agent's wallet and retrying. The request's body must
    /// be replayable (bytes or a string, not a stream).
    pub async fn send(&self, request: reqwest::Request) -> Result<Response, Error> {
        self.send_with(request, FetchOptions::default()).await
    }

    /// [`Agent::send`] with options for this request.
    pub async fn send_with(&self, request: reqwest::Request, options: FetchOptions) -> Result<Response, Error> {
        let emit = |event: PaymentEvent| {
            if let Some(hook) = &self.inner.on_payment {
                hook(&event);
            }
            if let Some(hook) = &options.on_payment {
                hook(&event);
            }
        };
        let retry = request.try_clone();
        let first = Response::buffer(self.inner.http.execute(request).await?).await?;
        if first.status != 402 {
            return Ok(first);
        }
        let Ok(challenge) = first.json::<Value>() else { return Ok(first) };
        let info = self.me(false).await?;
        let requirements = challenge
            .get("accepts")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|option| serde_json::from_value::<PaymentRequirements>(option.clone()).ok())
            .find(|option| option.scheme == SCHEME && option.network == info.network && option.asset == info.token);
        let Some(requirements) = requirements else { return Ok(first) };

        let refused = |reason: String, source: RefusalSource| {
            Error::PaymentRefused(PaymentRefused { reason, source, requirements: requirements.clone() })
        };
        let units: i64 = match requirements.max_amount_required.parse() {
            Ok(units) => units,
            Err(_) => return Err(refused("The service asked for an invalid amount".into(), RefusalSource::Client)),
        };
        let display = from_base_units(units);
        if let Some(reason) = self.refusal(&first.url, &requirements, units, &display, options.max_price.as_deref()).await {
            emit(PaymentEvent {
                kind: PaymentEventKind::Refused,
                amount: display,
                requirements: requirements.clone(),
                settlement: None,
                reason: Some(reason.clone()),
                source: Some(RefusalSource::Client),
            });
            return Err(refused(reason, RefusalSource::Client));
        }
        let Some(mut retry) = retry else {
            return Err(Error::Invalid(
                "This request has a body that can't be replayed after paying; use bytes or a string".into(),
            ));
        };

        emit(PaymentEvent {
            kind: PaymentEventKind::Paying,
            amount: display.clone(),
            requirements: requirements.clone(),
            settlement: None,
            reason: None,
            source: None,
        });
        let rpc = Rpc { url: info.rpc_url.clone(), http: self.inner.http.clone() };
        let payload = sign_payment(
            &rpc,
            &info.network_passphrase,
            &self.inner.keypair,
            &info.agent.wallet,
            &requirements,
            &info.simulation_source,
        )
        .await?;
        retry.headers_mut().insert(
            HeaderName::from_static("x-payment"),
            HeaderValue::from_str(&encode_header(&payload)?).map_err(|e| Error::Other(e.to_string()))?,
        );
        let paid = Response::buffer(self.inner.http.execute(retry).await?).await?;

        let settlement: Option<SettleResponse> =
            paid.header(PAYMENT_RESPONSE_HEADER).and_then(|receipt| decode_header(receipt).ok());
        if paid.status == 402 {
            let reason = settlement
                .as_ref()
                .and_then(|s| s.error_reason.clone())
                .filter(|r| !r.is_empty())
                .or_else(|| {
                    paid.json::<Value>()
                        .ok()
                        .and_then(|body| body.get("error").and_then(Value::as_str).map(str::to_string))
                        .filter(|r| !r.is_empty())
                })
                .unwrap_or_else(|| "Payment was not accepted".into());
            emit(PaymentEvent {
                kind: PaymentEventKind::Refused,
                amount: display,
                requirements: requirements.clone(),
                settlement,
                reason: Some(reason.clone()),
                source: Some(RefusalSource::Wallet),
            });
            return Err(refused(reason, RefusalSource::Wallet));
        }
        if settlement.is_some() {
            emit(PaymentEvent {
                kind: PaymentEventKind::Paid,
                amount: display,
                requirements: requirements.clone(),
                settlement,
                reason: None,
                source: None,
            });
        }
        Ok(paid)
    }

    /// Why this agent shouldn't sign the payment, or `None` if it may.
    async fn refusal(
        &self,
        url: &str,
        requirements: &PaymentRequirements,
        units: i64,
        display: &str,
        max_price: Option<&str>,
    ) -> Option<String> {
        if units <= 0 {
            return Some(format!("Asks a payment of {display}"));
        }
        if let Some(max) = self.inner.max_per_request.filter(|max| units > *max) {
            return Some(format!("Asks {display}, above this client's max_per_request of {}", from_base_units(max)));
        }
        if let Some(price) = max_price {
            match to_base_units(price) {
                Ok(limit) if units > limit => {
                    return Some(format!("Asks {display}, above the {price} expected for this request"));
                }
                Err(_) => return Some(format!("Invalid max price \"{price}\"")),
                Ok(_) => {}
            }
        }
        let pay_to = requirements.pay_to.as_str();
        match &self.inner.payees {
            PayeeRule::Any => {}
            PayeeRule::Only(addresses) => {
                if !addresses.iter().any(|a| a == pay_to) {
                    return Some(format!("Payee {} is not in this agent's allowed payees", short(pay_to)));
                }
            }
            PayeeRule::Directory => {
                let Some(origin) = origin_of(url) else {
                    return Some(format!("Can't tell which service {url} is"));
                };
                let listings = match self.directory(&origin).await {
                    Ok(listings) => listings,
                    Err(error) => return Some(format!("Could not check the Oryne directory: {error}")),
                };
                let host = origin.split_once("://").map_or(origin.as_str(), |(_, host)| host);
                let same_origin: Vec<&Listing> =
                    listings.iter().filter(|l| origin_of(&l.url).as_deref() == Some(origin.as_str())).collect();
                if !same_origin.iter().any(|l| l.pay_to == pay_to) {
                    if same_origin.is_empty() {
                        return Some(format!("{host} is not listed in the Oryne directory"));
                    }
                    let listed: Vec<String> = same_origin.iter().map(|l| short(&l.pay_to)).collect();
                    return Some(format!(
                        "{host} asks to be paid at {}, but its directory listing pays {}",
                        short(pay_to),
                        listed.join(", ")
                    ));
                }
            }
        }
        if let Some(hook) = &self.inner.before_pay {
            let check = PaymentCheck { url: url.to_string(), requirements: requirements.clone(), amount: display.to_string() };
            if let Some(reason) = hook(&check) {
                return Some(if reason.is_empty() { "Refused by before_pay".into() } else { reason });
            }
        }
        None
    }

    // ------------------------------------------------------------------ approvals

    /// Asks the owner to approve a payment the mandate refused. Returns the pending approval.
    pub async fn request_approval(
        &self,
        pay_to: &str,
        amount: &str,
        description: &str,
        resource: Option<&str>,
        reason: Option<&str>,
    ) -> Result<Approval, Error> {
        let mut body = json!({ "payTo": pay_to, "amount": amount, "description": description });
        if let Some(resource) = resource {
            body["resource"] = json!(resource);
        }
        if let Some(reason) = reason {
            body["reason"] = json!(reason);
        }
        parse_approval(self.api("POST", "/approvals", Some(body)).await?)
    }

    /// An approval's current state.
    pub async fn approval(&self, id: &str) -> Result<Approval, Error> {
        parse_approval(self.api("GET", &format!("/approvals/{id}"), None).await?)
    }

    /// Polls until the owner decides or `timeout` passes.
    pub async fn wait_for_approval(&self, id: &str, timeout: Duration, interval: Duration) -> Result<Approval, Error> {
        let deadline = Instant::now() + timeout;
        loop {
            let approval = self.approval(id).await?;
            if approval.status != "pending" || Instant::now() > deadline {
                return Ok(approval);
            }
            tokio::time::sleep(interval).await;
        }
    }
}

fn parse_approval(value: Value) -> Result<Approval, Error> {
    serde_json::from_value(value).map_err(|e| Error::Other(format!("Unexpected approval from the Oryne API: {e}")))
}
