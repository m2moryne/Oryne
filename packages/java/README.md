# Oryne for Java

Give an AI agent a wallet it can spend from, with limits it cannot break. Pay for services that charge
agents (x402), let your users connect their own wallets, or charge agents for your own API.

```xml
<dependency>
  <groupId>io.github.orgoryne</groupId>
  <artifactId>oryne</artifactId>
  <version>0.1.0-beta.1</version>
</dependency>
```

Java 17 or later (also fine for Kotlin and Android-side backends). **No runtime dependencies**: it uses only the
JDK's own HTTP client and crypto.

## Pay: an agent that buys things

Connect an agent in the [Oryne dashboard](https://pay.oryne.org/app); you get its secret key once.

```java
import org.oryne.*;

Agent agent = Agent.builder().secret(System.getenv("ORYNE_AGENT_SECRET")).build();

try {
    // Like HttpClient.send. When a service answers 402 Payment Required, the agent pays from its
    // wallet, inside the mandate its owner set, and retries.
    HttpResponse<byte[]> res = agent.get("https://demo.oryne.org/quote");
    System.out.println(new String(res.body(), StandardCharsets.UTF_8));
} catch (PaymentRefusedException refused) {
    System.out.println("not paid: " + refused.reason()); // e.g. OverBudget. Nothing moved.
}
```

`agent.send(HttpRequest)` works for any request. Requests are replayed after paying, so use replayable bodies
(`BodyPublishers.ofString`, `ofByteArray`).

### Check a payment before signing

```java
Agent agent = Agent.builder()
    .secret(secret)
    .maxPerRequest("1")                        // never pay more than 1 USDC for one request
    .payees(PayeeRule.directory())             // only services in the Oryne directory, at their listed address
    .beforePay(p -> p.url().endsWith("/expensive") ? "not that one" : null) // null pays; a reason refuses
    .onPayment(e -> System.out.println(e.type() + " " + e.amount()))
    .build();
```

Per request: `agent.send(request, "0.10", null)` refuses to pay more than 0.10 for that request. The wallet's on-chain
mandate is the hard limit and applies on top of all of these.

### Ask the owner when the mandate says no

```java
Approval pending = agent.requestApproval(payee, "5", "Q3 report", null, null);
Approval decided = agent.waitForApproval(pending.id(), Duration.ofMinutes(10), Duration.ofSeconds(3));
```

## Connect: let your users pay from their own wallets

Register your app under **Apps** in the [developer console](https://pay.oryne.org/app/developers/apps) to get a client ID.

```java
// 1. A user taps "Connect Oryne": make a key for them and send them to c.url().
Connect.Connection c = Connect.connectWithOryne(
    Connect.Options.of("app_…", "https://yourapp.com/oryne/callback", "2", "50")); // per payment, per period (USDC)
// Keep c.secret() and c.state() for this user in your database. Redirect them to c.url().

// 2. They approve and come back to your redirect address. Finish, then pay as usual.
try {
    Connect.Connected connected = Connect.completeConnection(callbackUrl, c.state(), c.secret(), null);
    connected.agent().get("https://paid.example.com/data");
} catch (Connect.ConnectException e) {
    // e.code().equals("access_denied") if they said no
}
```

The user sees your app's name and the exact limits and signs them onto their wallet with their passkey. The
contract enforces them, so your app can't spend more even if it is compromised.

## Get paid: charge agents for your API

```java
Paywall paywall = Paywall.builder()
    .payTo("G…your Stellar address")  // needs a trustline to the USDC the facilitator uses
    .facilitator("https://testnet-apiv1.oryne.org/v1/x402")
    .build();

// With the JDK's built-in server:
server.createContext("/search", paywall.wrap(searchHandler, "0.05", "Search results"));

// With anything else (Servlet, Spring, Javalin...): ask what the request owes.
Paywall.Result result = paywall.handle("0.05", requestUrl, request.getHeader("X-PAYMENT"), "Search results");
if (!result.paid()) {
    // answer result.status() (402) with Json.stringify(result.body()); send result.receipt() as X-PAYMENT-RESPONSE if set
}
```

Unpaid requests get `402 Payment Required` with what to pay. Paid ones are settled through the facilitator before
your code runs, in about 5 seconds, and the receipt goes back in `X-PAYMENT-RESPONSE`. Payments are final: no
chargebacks. Any [x402](https://x402.org) client can pay you.

## How it is built

The library signs Soroban authorization entries itself, with a small hand-written slice of Stellar XDR, so it needs
no Stellar SDK. Every byte it produces is checked against test vectors made by the reference SDK
([`packages/fixtures`](../fixtures)), and the same vectors check the other languages.

```sh
mvn test
```

## Links

[Oryne](https://pay.oryne.org) · [Docs](https://pay.oryne.org/docs) · [Source](https://github.com/m2moryne/Oryne) · MIT
