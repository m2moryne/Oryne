//! The whole payment, offline: a fake Stellar RPC, Oryne API and paid service.

mod support;

use std::sync::atomic::{AtomicI64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use oryne::{
    decode_header, encode_header, Agent, Error, FetchOptions, PayeeRule, PaymentEventKind, Paywall, RefusalSource,
    PAYMENT_RESPONSE_HEADER,
};
use serde_json::{json, Value};
use support::{serve, Req, Resp, Server};

fn vectors() -> Value {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../fixtures/conformance.json");
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn text(v: &Value, key: &str) -> String {
    v[key].as_str().unwrap().to_string()
}

#[derive(Default)]
struct State {
    payment_header: Mutex<Option<String>>,
    service_status: Mutex<u16>,
    service_reason: Mutex<Option<String>>,
    network: Mutex<String>,
    directory_pay_to: Mutex<String>,
    simulation_error: Mutex<Option<String>>,
    simulations: AtomicUsize,
    approval_polls: AtomicI64,
    api_auth: Mutex<Vec<String>>,
}

struct World {
    v: Value,
    state: Arc<State>,
    api: Server,
    service: Server,
    _rpc: Server,
}

async fn world() -> World {
    let v = vectors();
    let state = Arc::new(State {
        service_status: Mutex::new(200),
        network: Mutex::new("stellar-testnet".into()),
        directory_pay_to: Mutex::new(text(&v, "payee")),
        ..State::default()
    });
    let unsigned = v["signEntry"][0]["unsigned"].as_str().unwrap().to_string(); // legacy credentials
    let valid_until = v["signEntry"][0]["validUntil"].as_i64().unwrap();
    let account_xdr = text(&v["accountEntry"], "xdr");

    let rpc_state = Arc::clone(&state);
    let rpc = serve(move |req: Req| {
        let call = req.json();
        let result = match call["method"].as_str().unwrap_or("") {
            "getLedgerEntries" => json!({ "entries": [{ "xdr": account_xdr }] }),
            "getLatestLedger" => json!({ "sequence": valid_until - 24 }),
            "simulateTransaction" => {
                rpc_state.simulations.fetch_add(1, Ordering::SeqCst);
                match rpc_state.simulation_error.lock().unwrap().clone() {
                    Some(error) => json!({ "error": error }),
                    None => json!({ "results": [{ "auth": [unsigned] }] }),
                }
            }
            _ => return Resp::json(400, json!({})),
        };
        Resp::json(200, json!({ "jsonrpc": "2.0", "id": 1, "result": result }))
    })
    .await;

    let service_state = Arc::clone(&state);
    let (token, payee, wallet) = (text(&v, "token"), text(&v, "payee"), text(&v, "wallet"));
    let (token2, payee2) = (token.clone(), payee.clone());
    let service = serve(move |req: Req| {
        let Some(header) = req.headers.get("x-payment") else {
            return Resp::json(
                402,
                json!({ "x402Version": 1, "accepts": [{
                    "scheme": "exact", "network": "stellar-testnet", "asset": token2, "payTo": payee2,
                    "maxAmountRequired": "80000", "resource": req.target,
                }] }),
            );
        };
        *service_state.payment_header.lock().unwrap() = Some(header.clone());
        let status = *service_state.service_status.lock().unwrap();
        let mut receipt = json!({ "success": status == 200, "transaction": "txhash", "payer": wallet });
        if let Some(reason) = service_state.service_reason.lock().unwrap().clone() {
            receipt["errorReason"] = json!(reason);
        }
        let receipt = encode_header(&receipt).unwrap();
        let resp = if status == 200 {
            Resp::new(200, format!("paid:{}", req.text()))
        } else {
            Resp::json(status, json!({ "error": "nope" }))
        };
        resp.header("x-payment-response", &receipt)
    })
    .await;

    let api_state = Arc::clone(&state);
    let (rpc_url, service_url) = (rpc.url.clone(), service.url.clone());
    let v2 = v.clone();
    let api = serve(move |req: Req| {
        api_state.api_auth.lock().unwrap().push(req.headers.get("x-oryne-agent").cloned().unwrap_or_default());
        match (req.method.as_str(), req.path()) {
            ("GET", "/v1/agent") => Resp::json(
                200,
                json!({
                    "agent": { "publicKey": v2["agentPublicKey"], "wallet": v2["wallet"], "name": "Test" },
                    "network": *api_state.network.lock().unwrap(),
                    "rpcUrl": rpc_url,
                    "networkPassphrase": v2["passphrase"],
                    "token": v2["token"],
                    "simulationSource": v2["source"],
                    "walletBalance": "10",
                }),
            ),
            ("POST", "/v1/agent/approvals") => {
                let input = req.json();
                Resp::json(
                    201,
                    json!({ "id": "apr_1", "status": "pending", "amount": input["amount"], "payee": input["payTo"], "description": input["description"] }),
                )
            }
            (_, "/v1/agent/approvals/apr_1") => {
                let polls = api_state.approval_polls.fetch_add(1, Ordering::SeqCst) + 1;
                Resp::json(200, json!({ "id": "apr_1", "status": if polls >= 3 { "approved" } else { "pending" } }))
            }
            (_, "/v1/services") => Resp::json(
                200,
                json!({ "services": [{ "url": format!("{service_url}/data"), "payTo": *api_state.directory_pay_to.lock().unwrap() }] }),
            ),
            _ => Resp::json(404, json!({ "error": "Nothing here" })),
        }
    })
    .await;

    World { v, state, api, service, _rpc: rpc }
}

impl World {
    fn agent(&self) -> oryne::AgentBuilder {
        Agent::builder(text(&self.v, "agentSecret")).api_url(self.api.url.clone())
    }
}

fn refused(error: Error) -> oryne::PaymentRefused {
    match error {
        Error::PaymentRefused(refused) => *refused,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[tokio::test]
async fn agent_pays_a_402() {
    let w = world().await;
    let events = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::clone(&events);
    let agent = w
        .agent()
        .on_payment(move |e| seen.lock().unwrap().push(format!("{:?}:{}", e.kind, e.amount)))
        .build()
        .unwrap();
    let res = agent.get(&format!("{}/data", w.service.url)).await.unwrap();
    assert_eq!(res.status(), 200);
    assert_eq!(res.text(), "paid:");
    assert_eq!(*events.lock().unwrap(), vec!["Paying:0.008", "Paid:0.008"]);

    let header = w.state.payment_header.lock().unwrap().clone().unwrap();
    let payload: Value = decode_header(&header).unwrap();
    // The entry the agent signed is exactly what the reference SDK signs.
    assert_eq!(payload["payload"]["authorization"], w.v["signEntry"][0]["signed"]);
    assert_eq!(payload["payload"]["from"], w.v["wallet"]);
    assert_eq!(payload["network"], "stellar-testnet");
    assert_eq!(payload["scheme"], "exact");
    assert_eq!(payload["x402Version"], 1);
    assert_eq!(w.state.simulations.load(Ordering::SeqCst), 1);
    let prefix = format!("{}.", text(&w.v, "agentPublicKey"));
    for header in w.state.api_auth.lock().unwrap().iter() {
        assert!(header.starts_with(&prefix), "unsigned API call: {header}");
    }
}

#[tokio::test]
async fn agent_replays_the_body() {
    let w = world().await;
    let agent = w.agent().build().unwrap();
    let request = agent.http().post(format!("{}/data", w.service.url)).body("hello").build().unwrap();
    assert_eq!(agent.send(request).await.unwrap().text(), "paid:hello");
}

#[tokio::test]
async fn agent_leaves_other_answers_alone() {
    let w = world().await;
    let plain = serve(|_| Resp::new(200, "free")).await;
    assert_eq!(w.agent().build().unwrap().get(&plain.url).await.unwrap().text(), "free");

    let odd = serve(|_| Resp::new(402, "pay us somehow")).await;
    let res = w.agent().build().unwrap().get(&odd.url).await.unwrap();
    assert_eq!((res.status(), res.text()), (402, "pay us somehow".to_string()));

    // A 402 for a different network is handed back untouched.
    *w.state.network.lock().unwrap() = "stellar-mainnet".into();
    let res = w.agent().build().unwrap().get(&format!("{}/data", w.service.url)).await.unwrap();
    assert_eq!(res.status(), 402);
    assert!(res.text().contains("accepts"));
}

#[tokio::test]
async fn agent_refuses_before_signing() {
    let w = world().await;
    let url = format!("{}/data", w.service.url);
    let seen = Arc::new(Mutex::new(Vec::new()));
    let record = |seen: &Arc<Mutex<Vec<PaymentEventKind>>>| {
        let seen = Arc::clone(seen);
        move |e: &oryne::PaymentEvent| seen.lock().unwrap().push(e.kind)
    };
    let payee = text(&w.v, "payee");
    let cases: Vec<(&str, Agent)> = vec![
        (
            "above this client's max_per_request of 0.001",
            w.agent().max_per_request("0.001").on_payment(record(&seen)).build().unwrap(),
        ),
        (
            "is not in this agent's allowed payees",
            w.agent().payees(PayeeRule::Only(vec![text(&w.v, "wallet")])).on_payment(record(&seen)).build().unwrap(),
        ),
        (
            "not today",
            w.agent()
                .before_pay(move |p| {
                    assert_eq!(p.amount, "0.008");
                    assert_eq!(p.requirements.pay_to, payee);
                    Some("not today".to_string())
                })
                .on_payment(record(&seen))
                .build()
                .unwrap(),
        ),
    ];
    for (reason, agent) in cases {
        let r = refused(agent.get(&url).await.unwrap_err());
        assert_eq!(r.source, RefusalSource::Client);
        assert!(r.reason.contains(reason), "{}", r.reason);
    }
    // The most this one request may cost.
    let request = w.agent().build().unwrap().http().get(&url).build().unwrap();
    let options = FetchOptions { max_price: Some("0.005".into()), on_payment: None };
    let r = refused(w.agent().build().unwrap().send_with(request, options).await.unwrap_err());
    assert!(r.reason.contains("above the 0.005 expected"));
    assert_eq!(*seen.lock().unwrap(), vec![PaymentEventKind::Refused; 3]);
    assert_eq!(w.state.simulations.load(Ordering::SeqCst), 0);
    assert!(w.state.payment_header.lock().unwrap().is_none());
}

#[tokio::test]
async fn agent_payee_rules() {
    let w = world().await;
    let url = format!("{}/data", w.service.url);
    for rule in [PayeeRule::Only(vec![text(&w.v, "payee")]), PayeeRule::Directory] {
        assert_eq!(w.agent().payees(rule).build().unwrap().get(&url).await.unwrap().status(), 200);
    }
    // The directory now lists a different address than the 402 asks for.
    *w.state.directory_pay_to.lock().unwrap() = text(&w.v, "wallet");
    let r = refused(w.agent().payees(PayeeRule::Directory).build().unwrap().get(&url).await.unwrap_err());
    assert!(r.reason.contains("directory listing pays"), "{}", r.reason);
}

#[tokio::test]
async fn wallet_refusal() {
    let w = world().await;
    *w.state.service_status.lock().unwrap() = 402;
    *w.state.service_reason.lock().unwrap() = Some("OverBudget".into());
    let events = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::clone(&events);
    let agent = w.agent().on_payment(move |e| seen.lock().unwrap().push((e.kind, e.source))).build().unwrap();
    let r = refused(agent.get(&format!("{}/data", w.service.url)).await.unwrap_err());
    assert_eq!(r.source, RefusalSource::Wallet);
    assert_eq!(r.reason, "OverBudget");
    assert_eq!(r.requirements.pay_to, text(&w.v, "payee"));
    assert_eq!(events.lock().unwrap().last().copied(), Some((PaymentEventKind::Refused, Some(RefusalSource::Wallet))));
}

#[tokio::test]
async fn a_failed_simulation_names_the_contract_error() {
    let w = world().await;
    *w.state.simulation_error.lock().unwrap() = Some("HostError: Error(Contract, #7)".into());
    match w.agent().build().unwrap().get(&format!("{}/data", w.service.url)).await.unwrap_err() {
        Error::Stellar { contract_error, .. } => assert_eq!(contract_error.as_deref(), Some("OverPerTxLimit")),
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn api_errors_and_me() {
    let w = world().await;
    let agent = w.agent().build().unwrap();
    let info = agent.me(false).await.unwrap();
    assert_eq!(info.agent.wallet, text(&w.v, "wallet"));
    assert_eq!(info.token, text(&w.v, "token"));
    match agent.api("GET", "/nope", None).await.unwrap_err() {
        Error::Api { status, message } => assert_eq!((status, message.as_str()), (404, "Nothing here")),
        other => panic!("{other:?}"),
    }
    assert!(Agent::builder("nonsense").build().is_err());
}

#[tokio::test]
async fn approvals() {
    let w = world().await;
    let agent = w.agent().build().unwrap();
    let pending = agent.request_approval(&text(&w.v, "payee"), "5", "big report", None, None).await.unwrap();
    assert_eq!((pending.status.as_str(), pending.amount.as_str()), ("pending", "5"));
    let decided = agent.wait_for_approval(&pending.id, Duration::from_secs(5), Duration::from_millis(1)).await.unwrap();
    assert_eq!(decided.status, "approved");
    // Waiting stops when the time is up.
    w.state.approval_polls.store(-1000, Ordering::SeqCst);
    let waited = agent.wait_for_approval(&pending.id, Duration::from_millis(30), Duration::from_millis(5)).await.unwrap();
    assert_eq!(waited.status, "pending");
}

// ------------------------------------------------------------------ merchant

struct Facilitator {
    server: Server,
    info_hits: Arc<AtomicUsize>,
    settled: Arc<Mutex<Vec<String>>>,
}

async fn facilitator(v: &Value, answer: Value, status: u16) -> Facilitator {
    let info_hits = Arc::new(AtomicUsize::new(0));
    let settled = Arc::new(Mutex::new(Vec::new()));
    let (hits, log) = (Arc::clone(&info_hits), Arc::clone(&settled));
    let token = text(v, "token");
    let server = serve(move |req: Req| match req.path() {
        "/v1/info" => {
            hits.fetch_add(1, Ordering::SeqCst);
            Resp::json(200, json!({ "network": "stellar-testnet", "token": token, "tokenDecimals": 7 }))
        }
        "/v1/x402/settle" => {
            log.lock().unwrap().push(req.text());
            Resp::json(status, answer.clone())
        }
        _ => Resp::json(404, json!({})),
    })
    .await;
    Facilitator { server, info_hits, settled }
}

fn valid_header() -> String {
    encode_header(&json!({ "x402Version": 1, "scheme": "exact", "network": "stellar-testnet", "payload": { "from": "C", "authorization": "AAAA" } })).unwrap()
}

#[tokio::test]
async fn paywall_charges_and_settles() {
    let v = vectors();
    let f = facilitator(&v, json!({ "success": true, "transaction": "txhash", "payer": text(&v, "wallet") }), 200).await;
    let paywall = Paywall::builder(text(&v, "payee"), format!("{}/v1/x402/", f.server.url)).build().unwrap();

    // Unpaid: 402 with the price.
    let unpaid = paywall.handle("0.05", "https://shop.test/search?q=x", None, Some("Search results")).await.unwrap();
    assert!(!unpaid.paid);
    assert_eq!(unpaid.status, 402);
    let body = unpaid.body.unwrap();
    assert_eq!(body["error"], "Payment required");
    let a = &body["accepts"][0];
    assert_eq!(a["maxAmountRequired"], v["requirements"]["maxAmountRequired"]);
    assert_eq!(a["payTo"], v["payee"]);
    assert_eq!(a["asset"], v["token"]);
    assert_eq!(a["network"], "stellar-testnet");
    assert_eq!(a["description"], "Search results");
    assert_eq!(a["facilitator"], format!("{}/v1/x402", f.server.url));
    assert_eq!(a["resource"], "https://shop.test/search?q=x");

    // Paid: settled through the facilitator, then let through.
    let paid = paywall.handle("0.05", "https://shop.test/search?q=x", Some(&valid_header()), None).await.unwrap();
    assert!(paid.paid);
    assert_eq!(paid.settlement.unwrap().transaction.as_deref(), Some("txhash"));
    let receipt: Value = decode_header(&paid.receipt.unwrap()).unwrap();
    assert_eq!(receipt["success"], true);
    assert_eq!(f.settled.lock().unwrap().len(), 1);
    assert!(f.settled.lock().unwrap()[0].contains(&format!("\"payTo\":\"{}\"", text(&v, "payee"))));
    assert_eq!(f.info_hits.load(Ordering::SeqCst), 1); // the network was asked for once

    // A garbage header is refused without bothering the facilitator.
    let garbage = paywall.handle("0.05", "https://shop.test/a", Some("%%%"), None).await.unwrap();
    assert!(!garbage.paid);
    assert_eq!(f.settled.lock().unwrap().len(), 1);
    let _ = PAYMENT_RESPONSE_HEADER;
}

#[tokio::test]
async fn paywall_refusals() {
    let v = vectors();
    let cases = [
        (json!({ "errorReason": "OverBudget" }), 200, "OverBudget"),
        (json!({}), 200, "Payment was not accepted"),
        (json!("not an object"), 200, "unreadable"),
        (json!({}), 500, "Facilitator 500"),
    ];
    for (answer, status, reason) in cases {
        let f = facilitator(&v, answer, status).await;
        let paywall = Paywall::builder(text(&v, "payee"), format!("{}/v1/x402", f.server.url))
            .network("stellar-testnet", text(&v, "token"))
            .build()
            .unwrap();
        let result = paywall.handle("0.05", "https://x.test/a", Some(&valid_header()), None).await.unwrap();
        assert!(!result.paid);
        assert_eq!(result.status, 402);
        assert!(result.body.unwrap()["error"].as_str().unwrap().contains(reason), "{reason}");
        assert_eq!(f.info_hits.load(Ordering::SeqCst), 0); // the network was given, so not asked for
    }

    // A facilitator that is down.
    let down = Paywall::builder(text(&v, "payee"), "http://127.0.0.1:1/v1/x402")
        .network("stellar-testnet", text(&v, "token"))
        .build()
        .unwrap();
    let result = down.handle("0.05", "https://x.test/a", Some(&valid_header()), None).await.unwrap();
    assert!(result.body.unwrap()["error"].as_str().unwrap().contains("Facilitator unreachable"));

    // Without the network given, a facilitator that can't say makes the paywall unavailable, not open.
    let blind = Paywall::builder(text(&v, "payee"), "http://127.0.0.1:1/v1/x402").build().unwrap();
    assert!(blind.handle("1", "https://x.test/a", None, None).await.is_err());
    assert!(Paywall::builder("", "").build().is_err());
}

#[tokio::test]
async fn paywall_pricing() {
    let v = vectors();
    let paywall = Paywall::builder(text(&v, "payee"), "http://x.test/v1/x402")
        .network("stellar-testnet", text(&v, "token"))
        .decimals(6)
        .build()
        .unwrap();
    assert_eq!(paywall.requirements("1.5", "https://x.test/a", None).await.unwrap().max_amount_required, "1500000");
    assert!(paywall.requirements("-1", "https://x.test/a", None).await.is_err());
}
