# Oryne for Rust

Give an AI agent a wallet it can spend from, with limits it cannot break. Pay for services that charge
agents (x402), let your users connect their own wallets, or charge agents for your own API.

```toml
[dependencies]
oryne = "0.1.0-beta.1"
tokio = { version = "1", features = ["macros", "rt-multi-thread"] }
```

Async, on [tokio](https://tokio.rs) and [reqwest](https://docs.rs/reqwest) (rustls). It signs Soroban
authorization entries itself, so it needs no Stellar SDK.

## Pay: an agent that buys things

Connect an agent in the [Oryne dashboard](https://pay.oryne.org/app); you get its secret key once.

```rust
use oryne::{Agent, Error};

#[tokio::main]
async fn main() -> Result<(), Error> {
    let agent = Agent::builder(std::env::var("ORYNE_AGENT_SECRET").unwrap()).build()?;

    // When a service answers 402 Payment Required, the agent pays from its wallet, inside the
    // mandate its owner set, and retries.
    match agent.get("https://demo.oryne.org/quote").await {
        Ok(response) => println!("{}", response.text()),
        Err(Error::PaymentRefused(refused)) => println!("not paid: {}", refused.reason), // e.g. OverBudget. Nothing moved.
        Err(other) => return Err(other),
    }
    Ok(())
}
```

`agent.send(request)` works for any request you build with `agent.http()`. Bodies must be replayable (bytes or a
string), because the request is sent again after paying.

### Check a payment before signing

```rust
use oryne::{Agent, PayeeRule};

let agent = Agent::builder(secret)
    .max_per_request("1")                 // never pay more than 1 USDC for one request
    .payees(PayeeRule::Directory)         // only services in the Oryne directory, at their listed address
    .before_pay(|p| p.url.ends_with("/expensive").then(|| "not that one".to_string())) // None pays; a reason refuses
    .on_payment(|e| println!("{:?} {}", e.kind, e.amount))
    .build()?;
```

Per request: `agent.send_with(request, FetchOptions { max_price: Some("0.10".into()), on_payment: None })`. The wallet's
on-chain mandate is the hard limit and applies on top of all of these.

### Ask the owner when the mandate says no

```rust
let pending = agent.request_approval(payee, "5", "Q3 report", None, None).await?;
let decided = agent.wait_for_approval(&pending.id, Duration::from_secs(600), Duration::from_secs(3)).await?;
```

## Connect: let your users pay from their own wallets

Register your app under **Apps** in the [developer console](https://pay.oryne.org/app/developers/apps) to get a client ID.

```rust
use oryne::{complete_connection, connect_with_oryne, ConnectOptions, Error};

// 1. A user taps "Connect Oryne": make a key for them and send them to c.url.
let c = connect_with_oryne(ConnectOptions::new(
    "app_…",
    "https://yourapp.com/oryne/callback", // registered for the app
    "2",                                   // most per payment, USDC
    "50",                                  // most per period
))?;
// Keep c.secret and c.state for this user in your database. Redirect them to c.url.

// 2. They approve and come back to your redirect address. Finish, then pay as usual.
match complete_connection(callback_url, &c.state, &c.secret, None) {
    Ok(connected) => { connected.agent.get("https://paid.example.com/data").await?; }
    Err(Error::Connect { code }) if code == "access_denied" => { /* they said no */ }
    Err(other) => return Err(other),
}
```

The user sees your app's name and the exact limits and signs them onto their wallet with their passkey. The
contract enforces them, so your app can't spend more even if it is compromised.

## Get paid: charge agents for your API

```rust
use oryne::Paywall;

let paywall = Paywall::builder(
    "G…your Stellar address",                     // needs a trustline to the USDC the facilitator uses
    "https://testnet-apiv1.oryne.org/v1/x402",
)
.build()?;

// In any framework (axum, actix, rocket...): ask what the request owes, then answer.
let result = paywall.handle("0.05", &request_url, x_payment_header, Some("Search results")).await?;
if !result.paid {
    // answer result.status (402) with result.body as JSON,
    // and send result.receipt as the X-PAYMENT-RESPONSE header when it is set
}
```

Unpaid requests get `402 Payment Required` with what to pay. Paid ones are settled through the facilitator before
your code runs, in about 5 seconds, and the receipt goes back in `X-PAYMENT-RESPONSE`. Payments are final: no
chargebacks. Any [x402](https://x402.org) client can pay you.

## How it is built

Every byte the crate produces is checked against test vectors made by the reference SDK
([`packages/fixtures`](../fixtures)), and the same vectors check the other languages.

```sh
cargo test
```

## Links

[Oryne](https://pay.oryne.org) · [Docs](https://pay.oryne.org/docs) · [Source](https://github.com/m2moryne/Oryne) · MIT
