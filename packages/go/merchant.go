package oryne

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// Charge AI agents per request. Unpaid requests get 402 Payment Required with
// what to pay; paid ones are settled through the Oryne facilitator (in about 5
// seconds, final, no chargebacks) before your handler runs. Any x402 client can
// pay, not only Oryne agents.
//
//	paywall, _ := oryne.NewPaywall(oryne.PaywallOptions{
//		PayTo:       "G...your Stellar address",
//		Facilitator: "https://testnet-apiv1.oryne.org/v1/x402",
//	})
//	mux.Handle("/search", paywall.Middleware("0.05", "Search results")(searchHandler))

// PaywallOptions configure a Paywall.
type PaywallOptions struct {
	// PayTo is your Stellar address. A G... account needs a trustline to the token.
	PayTo string
	// Facilitator is the Oryne facilitator, e.g. https://testnet-apiv1.oryne.org/v1/x402.
	Facilitator string
	// Network and Asset, together, skip asking the facilitator's API which network and token it uses.
	Network string
	Asset   string
	// Decimals of the asset. Defaults to 7.
	Decimals   int
	HTTPClient *http.Client
}

// Paywall decides what a request owes and whether it has paid.
type Paywall struct {
	payTo       string
	facilitator string
	http        *http.Client

	mu       sync.Mutex
	resolved *paywallNetwork
}

type paywallNetwork struct {
	network  string
	asset    string
	decimals int
}

// NewPaywall makes a paywall for your address.
func NewPaywall(options PaywallOptions) (*Paywall, error) {
	if options.PayTo == "" || options.Facilitator == "" {
		return nil, errors.New("PayTo and Facilitator are required")
	}
	p := &Paywall{
		payTo:       options.PayTo,
		facilitator: strings.TrimRight(options.Facilitator, "/"),
		http:        options.HTTPClient,
	}
	if p.http == nil {
		p.http = &http.Client{Timeout: 60 * time.Second}
	}
	if options.Network != "" && options.Asset != "" {
		decimals := options.Decimals
		if decimals == 0 {
			decimals = Decimals
		}
		p.resolved = &paywallNetwork{network: options.Network, asset: options.Asset, decimals: decimals}
	}
	return p, nil
}

func (p *Paywall) network(ctx context.Context) (*paywallNetwork, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.resolved != nil {
		return p.resolved, nil
	}
	parsed, err := url.Parse(p.facilitator)
	if err != nil {
		return nil, err
	}
	parsed.Path, parsed.RawQuery = "/v1/info", ""
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, parsed.String(), nil)
	if err != nil {
		return nil, err
	}
	// Asked again after a failure: a facilitator that was briefly down shouldn't fail forever.
	res, err := p.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode >= 400 {
		return nil, fmt.Errorf("facilitator info answered %d", res.StatusCode)
	}
	var info struct {
		Network       string `json:"network"`
		Token         string `json:"token"`
		TokenDecimals int    `json:"tokenDecimals"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&info); err != nil {
		return nil, err
	}
	if info.TokenDecimals == 0 {
		info.TokenDecimals = Decimals
	}
	p.resolved = &paywallNetwork{network: info.Network, asset: info.Token, decimals: info.TokenDecimals}
	return p.resolved, nil
}

// Requirements is the payment a request to resource must make, as in a 402's "accepts".
func (p *Paywall) Requirements(ctx context.Context, price, resource, description string) (*PaymentRequirements, error) {
	net, err := p.network(ctx)
	if err != nil {
		return nil, err
	}
	units, err := ToBaseUnits(price, net.decimals)
	if err != nil {
		return nil, err
	}
	return &PaymentRequirements{
		Scheme:            scheme,
		Network:           net.network,
		Asset:             net.asset,
		MaxAmountRequired: fmt.Sprintf("%d", units),
		PayTo:             p.payTo,
		Resource:          resource,
		Description:       description,
		Facilitator:       p.facilitator,
		MaxTimeoutSeconds: 60,
	}, nil
}

// Settle settles a payment through the facilitator. It never fails for a bad
// payment: it says why instead.
func (p *Paywall) Settle(ctx context.Context, paymentHeader string, required PaymentRequirements) SettleResponse {
	var payload json.RawMessage
	var decoded any
	if DecodeHeader(paymentHeader, &decoded) != nil {
		return SettleResponse{ErrorReason: "Malformed X-PAYMENT header"}
	}
	payload, _ = json.Marshal(decoded)
	body, _ := json.Marshal(map[string]any{"paymentPayload": payload, "paymentRequirements": required})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.facilitator+"/settle", bytes.NewReader(body))
	if err != nil {
		return SettleResponse{ErrorReason: fmt.Sprintf("Facilitator unreachable: %v", err)}
	}
	req.Header.Set("content-type", "application/json")
	res, err := p.http.Do(req)
	if err != nil {
		return SettleResponse{ErrorReason: fmt.Sprintf("Facilitator unreachable: %v", err)}
	}
	defer res.Body.Close()
	if res.StatusCode >= 400 {
		return SettleResponse{ErrorReason: fmt.Sprintf("Facilitator %d", res.StatusCode)}
	}
	var settlement SettleResponse
	if err := json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&settlement); err != nil {
		return SettleResponse{ErrorReason: "Facilitator sent an unreadable answer"}
	}
	return settlement
}

// PaywallResult is what to do with a request.
type PaywallResult struct {
	// Paid: let the request through. Otherwise answer Status (402) with Body.
	Paid   bool
	Status int
	Body   map[string]any
	// Receipt, when set, goes in the X-PAYMENT-RESPONSE header either way.
	Receipt    string
	Settlement *SettleResponse
}

func challenge(required PaymentRequirements, reason string) map[string]any {
	return map[string]any{"x402Version": x402Version, "error": reason, "accepts": []PaymentRequirements{required}}
}

// Handle handles one request: a 402 with what to pay, or paid (settled) and let through.
// It returns an error only when the paywall itself can't work (the facilitator's
// network can't be found out).
func (p *Paywall) Handle(ctx context.Context, price, resourceURL, paymentHeader, description string) (*PaywallResult, error) {
	required, err := p.Requirements(ctx, price, resourceURL, description)
	if err != nil {
		return nil, err
	}
	if paymentHeader == "" {
		return &PaywallResult{Status: http.StatusPaymentRequired, Body: challenge(*required, "Payment required")}, nil
	}
	settlement := p.Settle(ctx, paymentHeader, *required)
	receipt, _ := EncodeHeader(settlement)
	if !settlement.Success {
		reason := settlement.ErrorReason
		if reason == "" {
			reason = "Payment was not accepted"
		}
		return &PaywallResult{Status: http.StatusPaymentRequired, Body: challenge(*required, reason), Receipt: receipt, Settlement: &settlement}, nil
	}
	return &PaywallResult{Paid: true, Status: http.StatusOK, Receipt: receipt, Settlement: &settlement}, nil
}

type settlementKey struct{}

// SettlementFrom is the settlement of a paid request, inside a handler wrapped by Middleware.
func SettlementFrom(ctx context.Context) (SettleResponse, bool) {
	settlement, ok := ctx.Value(settlementKey{}).(SettleResponse)
	return settlement, ok
}

// Middleware charges price (in token units, e.g. "0.05") for each request to the
// wrapped handler. The paid request's settlement is available from SettlementFrom.
func (p *Paywall) Middleware(price, description string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			result, err := p.Handle(r.Context(), price, resourceURL(r), r.Header.Get(PaymentHeader), description)
			if err != nil {
				http.Error(w, "payments are unavailable right now", http.StatusServiceUnavailable)
				return
			}
			if result.Receipt != "" {
				w.Header().Set(PaymentResponseHeader, result.Receipt)
			}
			if !result.Paid {
				w.Header().Set("content-type", "application/json")
				w.WriteHeader(result.Status)
				_ = json.NewEncoder(w).Encode(result.Body)
				return
			}
			next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), settlementKey{}, *result.Settlement)))
		})
	}
}

// resourceURL is the address the client asked for, including behind a proxy.
func resourceURL(r *http.Request) string {
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	if forwarded := r.Header.Get("X-Forwarded-Proto"); forwarded != "" {
		scheme = strings.TrimSpace(strings.Split(forwarded, ",")[0])
	}
	return scheme + "://" + r.Host + r.URL.RequestURI()
}
