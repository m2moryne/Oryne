// Package oryne gives an AI agent a wallet it can spend from, with limits it cannot break.
//
// An Agent works like an HTTP client. When a service answers 402 Payment
// Required (x402), it pays in USDC from the agent's Oryne wallet on Stellar and
// retries. The wallet's smart contract checks every payment against the mandate
// the owner set: per-payment limit, budget, allowed payees and expiry.
//
//	agent, _ := oryne.NewAgent(oryne.Options{Secret: os.Getenv("ORYNE_AGENT_SECRET")})
//	resp, err := agent.Get(ctx, "https://api.example.com/search?q=stellar")
//
// To let your users pay from their own wallets, see ConnectWithOryne. To charge
// agents for your own API, see Paywall.
//
// The package has no dependencies outside the standard library.
package oryne
