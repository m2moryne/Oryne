# Oryne for Go

Give an AI agent a wallet it can spend from, with limits it cannot break. Pay for services that charge
agents (x402), let your users connect their own wallets, or charge agents for your own API.

```sh
go get github.com/m2moryne/Oryne/packages/go@v0.1.0-beta.1
```

Go 1.22 or later. **No dependencies** outside the standard library.

## Pay: an agent that buys things

Connect an agent in the [Oryne dashboard](https://pay.oryne.org/app); you get its secret key once.

```go
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"

	oryne "github.com/m2moryne/Oryne/packages/go"
)

func main() {
	agent, err := oryne.NewAgent(oryne.Options{Secret: os.Getenv("ORYNE_AGENT_SECRET")})
	if err != nil {
		panic(err)
	}

	// Like http.Get. When a service answers 402 Payment Required, the agent pays
	// from its wallet, inside the mandate its owner set, and retries.
	res, err := agent.Get(context.Background(), "https://demo.oryne.org/quote")
	var refused *oryne.PaymentRefusedError
	if errors.As(err, &refused) {
		fmt.Println("not paid:", refused.Reason) // e.g. OverBudget. Nothing moved.
		return
	}
	if err != nil {
		panic(err)
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(res.Body)
	fmt.Println(string(body))
}
```

`agent.Do(req)` works for any request. A body must be replayable (`strings.NewReader`, `bytes.NewReader`).

### Check a payment before signing

```go
agent, _ := oryne.NewAgent(oryne.Options{
	Secret:        secret,
	MaxPerRequest: "1",                              // never pay more than 1 USDC for one request
	Payees:        oryne.DirectoryPayees(),          // only services in the Oryne directory, at their listed address
	BeforePay: func(p oryne.PaymentCheck) error {    // the last say
		if strings.HasSuffix(p.URL, "/expensive") {
			return errors.New("not that one")
		}
		return nil
	},
	OnPayment: func(e oryne.PaymentEvent) { log.Println(e.Type, e.Amount) },
})
```

Per request: `agent.Get(ctx, url, oryne.WithMaxPrice("0.10"))`. The wallet's on-chain mandate is the hard
limit and applies on top of all of these.

### Ask the owner when the mandate says no

```go
approval, _ := agent.RequestApproval(ctx, oryne.ApprovalRequest{PayTo: payee, Amount: "5", Description: "Q3 report"})
decided, _ := agent.WaitForApproval(ctx, approval.ID, 0) // polls until the owner decides or ctx ends
```

## Connect: let your users pay from their own wallets

Register your app under **Apps** in the [developer console](https://pay.oryne.org/app/developers/apps) to get a client ID.

```go
// 1. A user taps "Connect Oryne": make a key for them and send them to c.URL.
c, err := oryne.ConnectWithOryne(oryne.ConnectOptions{
	ClientID:    "app_…",
	RedirectURI: "https://yourapp.com/oryne/callback", // registered for the app
	PerTx:       "2",  // most per payment, USDC
	Budget:      "50", // most per period
})
// Keep c.Secret and c.State for this user in your database. Redirect them to c.URL.

// 2. They approve and come back to your RedirectURI. Finish, then pay as usual.
agent, err := oryne.CompleteConnection(callbackURL, c.State, c.Secret, "")
var denied *oryne.ConnectError // Code == "access_denied" if they said no
res, err := agent.Get(ctx, "https://paid.example.com/data")
```

The user sees your app's name and the exact limits and signs them onto their wallet with their passkey.
The contract enforces them, so your app can't spend more even if it is compromised.

## Get paid: charge agents for your API

```go
paywall, _ := oryne.NewPaywall(oryne.PaywallOptions{
	PayTo:       "G…your Stellar address", // needs a trustline to the USDC the facilitator uses
	Facilitator: "https://testnet-apiv1.oryne.org/v1/x402",
})

mux := http.NewServeMux()
mux.Handle("/search", paywall.Middleware("0.05", "Search results")(http.HandlerFunc(
	func(w http.ResponseWriter, r *http.Request) {
		payment, _ := oryne.SettlementFrom(r.Context()) // transaction, payer
		fmt.Fprintf(w, "results (paid in %s)", payment.Transaction)
	})))
```

Unpaid requests get `402 Payment Required` with what to pay. Paid ones are settled through the facilitator
before your handler runs, in about 5 seconds, and the receipt goes back in `X-PAYMENT-RESPONSE`. Payments
are final: no chargebacks. Any [x402](https://x402.org) client can pay you. For other routers,
`paywall.Handle(ctx, price, url, paymentHeader, description)` returns what to answer.

## How it is built

The package signs Soroban authorization entries itself, with a small hand-written slice of Stellar XDR, so it
needs no Stellar SDK. Every byte it produces is checked against test vectors made by the reference SDK
([`packages/fixtures`](../fixtures)), and the same vectors check the other languages.

```sh
go test ./...
```

## Links

[Oryne](https://pay.oryne.org) · [Docs](https://pay.oryne.org/docs) · [Source](https://github.com/m2moryne/Oryne) · MIT
