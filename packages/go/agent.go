package oryne

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"
)

// DefaultAPIURL is the hosted Oryne API (Stellar testnet).
const DefaultAPIURL = "https://testnet-apiv1.oryne.org"

const directoryTTL = 5 * time.Minute

// Options configure an Agent.
type Options struct {
	// Secret is the agent's secret key (S...). Required.
	Secret string
	// APIURL is the Oryne API. Defaults to ORYNE_API_URL, then the hosted testnet API.
	APIURL string
	// MaxPerRequest is the most this client pays for a single request, whatever a
	// service asks, in token units, e.g. "1".
	MaxPerRequest string
	// Payees narrows who the agent may pay. The zero value allows any payee.
	Payees PayeeRule
	// BeforePay has the last say before signing.
	BeforePay BeforePay
	// OnPayment is told as payments progress: paying, paid and refused.
	OnPayment func(PaymentEvent)
	// HTTPClient is used for every request. Defaults to a client with a 60 second timeout.
	HTTPClient *http.Client
}

// PaymentEvent describes a payment as it progresses.
type PaymentEvent struct {
	// Type is "paying", "paid" or "refused".
	Type         string
	Amount       string
	Requirements PaymentRequirements
	Settlement   *SettleResponse
	Reason       string
	Source       RefusalSource
}

// AgentInfo is the agent, its wallet, its limits and what it has left.
type AgentInfo struct {
	Agent struct {
		PublicKey string `json:"publicKey"`
		Wallet    string `json:"wallet"`
		Name      string `json:"name"`
		Status    string `json:"status"`
		PerTx     string `json:"perTx"`
		Budget    string `json:"budget"`
		Remaining string `json:"remaining"`
	} `json:"agent"`
	Network           string `json:"network"`
	RPCURL            string `json:"rpcUrl"`
	NetworkPassphrase string `json:"networkPassphrase"`
	Token             string `json:"token"`
	SimulationSource  string `json:"simulationSource"`
	WalletBalance     string `json:"walletBalance"`
}

// Approval is a payment the owner is asked to allow beyond the agent's mandate.
type Approval struct {
	ID string `json:"id"`
	// Status is pending, approved, declined, expired or used.
	Status      string `json:"status"`
	Amount      string `json:"amount"`
	Payee       string `json:"payee"`
	Description string `json:"description"`
}

// ApprovalRequest asks the owner to approve one payment the mandate refused.
type ApprovalRequest struct {
	PayTo       string `json:"payTo"`
	Amount      string `json:"amount"`
	Description string `json:"description"`
	Resource    string `json:"resource,omitempty"`
	Reason      string `json:"reason,omitempty"`
}

// Agent is an Oryne agent: an HTTP client that pays 402 Payment Required from
// the agent's wallet. It is safe for concurrent use.
type Agent struct {
	keypair       *Keypair
	apiURL        string
	maxPerRequest int64
	hasMax        bool
	payees        PayeeRule
	beforePay     BeforePay
	onPayment     func(PaymentEvent)
	http          *http.Client

	mu       sync.Mutex
	info     *AgentInfo
	listings map[string]cachedListings
}

type cachedListings struct {
	at       time.Time
	listings []listing
}

// NewAgent makes an agent from its secret key.
func NewAgent(options Options) (*Agent, error) {
	keypair, err := KeypairFromSecret(options.Secret)
	if err != nil {
		return nil, err
	}
	apiURL := options.APIURL
	if apiURL == "" {
		apiURL = os.Getenv("ORYNE_API_URL")
	}
	if apiURL == "" {
		apiURL = DefaultAPIURL
	}
	a := &Agent{
		keypair:   keypair,
		apiURL:    strings.TrimRight(apiURL, "/"),
		payees:    options.Payees,
		beforePay: options.BeforePay,
		onPayment: options.OnPayment,
		http:      options.HTTPClient,
		listings:  map[string]cachedListings{},
	}
	if a.http == nil {
		a.http = &http.Client{Timeout: 60 * time.Second}
	}
	if options.MaxPerRequest != "" {
		max, err := ToBaseUnits(options.MaxPerRequest)
		if err != nil {
			return nil, fmt.Errorf("MaxPerRequest: %w", err)
		}
		a.maxPerRequest, a.hasMax = max, true
	}
	return a, nil
}

// PublicKey is the agent's G... address.
func (a *Agent) PublicKey() string { return a.keypair.PublicKey() }

// ---------------------------------------------------------------- Oryne API

// apiAuthHeader is the signed header the API checks: the agent signs the method,
// path and time.
func apiAuthHeader(k *Keypair, method, pathname string, timestamp int64) string {
	message := fmt.Sprintf("oryne-agent\n%s\n%s\n%d", method, pathname, timestamp)
	signature := base64.StdEncoding.EncodeToString(k.sign([]byte(message)))
	return fmt.Sprintf("%s.%d.%s", k.PublicKey(), timestamp, signature)
}

// API calls the Oryne agent API; each request is signed with the agent key.
// out may be nil.
func (a *Agent) API(ctx context.Context, method, path string, body, out any) error {
	target := a.apiURL + "/v1/agent" + path
	parsed, err := url.Parse(target)
	if err != nil {
		return err
	}
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, target, reader)
	if err != nil {
		return err
	}
	req.Header.Set("x-oryne-agent", apiAuthHeader(a.keypair, strings.ToUpper(method), parsed.Path, time.Now().Unix()))
	if body != nil {
		req.Header.Set("content-type", "application/json")
	}
	res, err := a.http.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if res.StatusCode >= 400 {
		var failure struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(data, &failure)
		message := failure.Error
		if message == "" {
			message = fmt.Sprintf("Oryne API %d", res.StatusCode)
		}
		return &APIError{Message: message, Status: res.StatusCode}
	}
	if out == nil {
		return nil
	}
	return json.Unmarshal(data, out)
}

// Me returns the agent, its wallet, its limits and what it has left. Cached after the first call.
func (a *Agent) Me(ctx context.Context, refresh ...bool) (*AgentInfo, error) {
	a.mu.Lock()
	cached := a.info
	a.mu.Unlock()
	if cached != nil && !(len(refresh) > 0 && refresh[0]) {
		return cached, nil
	}
	var info AgentInfo
	if err := a.API(ctx, http.MethodGet, "", nil, &info); err != nil {
		return nil, err
	}
	a.mu.Lock()
	a.info = &info
	a.mu.Unlock()
	return &info, nil
}

// directory looks up the Oryne directory's listings for an origin, cached for a few minutes.
func (a *Agent) directory(ctx context.Context) func(origin string) ([]listing, error) {
	return func(origin string) ([]listing, error) {
		a.mu.Lock()
		cached, ok := a.listings[origin]
		a.mu.Unlock()
		if ok && time.Since(cached.at) < directoryTTL {
			return cached.listings, nil
		}
		host := strings.SplitN(origin, "://", 2)[1]
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, a.apiURL+"/v1/services?host="+url.QueryEscape(host), nil)
		if err != nil {
			return nil, err
		}
		res, err := a.http.Do(req)
		if err != nil {
			return nil, err
		}
		defer res.Body.Close()
		if res.StatusCode >= 400 {
			return nil, fmt.Errorf("directory answered %d", res.StatusCode)
		}
		var answer struct {
			Services []listing `json:"services"`
		}
		if err := json.NewDecoder(io.LimitReader(res.Body, 4<<20)).Decode(&answer); err != nil {
			return nil, err
		}
		a.mu.Lock()
		a.listings[origin] = cachedListings{at: time.Now(), listings: answer.Services}
		a.mu.Unlock()
		return answer.Services, nil
	}
}

// ---------------------------------------------------------------- paying

type fetchConfig struct {
	maxPrice  string
	onPayment func(PaymentEvent)
}

// FetchOption changes how one request pays.
type FetchOption func(*fetchConfig)

// WithMaxPrice refuses to pay more than this for this request, in token units, e.g. "0.10".
func WithMaxPrice(price string) FetchOption { return func(c *fetchConfig) { c.maxPrice = price } }

// WithOnPayment is told about this request's payment, as well as the agent's own hook.
func WithOnPayment(fn func(PaymentEvent)) FetchOption {
	return func(c *fetchConfig) { c.onPayment = fn }
}

// Get makes a GET request, paying a 402 from the agent's wallet.
func (a *Agent) Get(ctx context.Context, target string, options ...FetchOption) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, err
	}
	return a.Do(req, options...)
}

// Do sends a request, paying a 402 Payment Required from the agent's wallet and
// retrying. It returns *PaymentRefusedError when the payment isn't made. A
// request with a body must be replayable (http.NewRequest sets this up for
// bytes.Reader, bytes.Buffer and strings.Reader bodies).
func (a *Agent) Do(req *http.Request, options ...FetchOption) (*http.Response, error) {
	var config fetchConfig
	for _, option := range options {
		option(&config)
	}
	ctx := req.Context()
	emit := func(event PaymentEvent) {
		if a.onPayment != nil {
			a.onPayment(event)
		}
		if config.onPayment != nil {
			config.onPayment(event)
		}
	}

	first, err := a.http.Do(req)
	if err != nil || first.StatusCode != http.StatusPaymentRequired {
		return first, err
	}
	challengeBody, _ := io.ReadAll(io.LimitReader(first.Body, 1<<20))
	first.Body.Close()
	restore := func() *http.Response {
		first.Body = io.NopCloser(bytes.NewReader(challengeBody))
		return first
	}

	var challenge struct {
		Accepts []PaymentRequirements `json:"accepts"`
	}
	if json.Unmarshal(challengeBody, &challenge) != nil {
		return restore(), nil
	}
	info, err := a.Me(ctx)
	if err != nil {
		return nil, err
	}
	var requirements *PaymentRequirements
	for i := range challenge.Accepts {
		option := challenge.Accepts[i]
		if option.Scheme == scheme && option.Network == info.Network && option.Asset == info.Token {
			requirements = &option
			break
		}
	}
	if requirements == nil {
		return restore(), nil
	}

	units, parseErr := parseUnits(requirements.MaxAmountRequired)
	display := FromBaseUnits(units)
	if parseErr != nil {
		return nil, &PaymentRefusedError{Reason: "The service asked for an invalid amount", Source: RefusedByClient, Requirements: *requirements}
	}
	if reason := a.refusal(ctx, first.Request.URL.String(), *requirements, units, display, config.maxPrice); reason != "" {
		emit(PaymentEvent{Type: "refused", Amount: display, Requirements: *requirements, Reason: reason, Source: RefusedByClient})
		return nil, &PaymentRefusedError{Reason: reason, Source: RefusedByClient, Requirements: *requirements}
	}
	if req.Body != nil && req.GetBody == nil {
		return nil, errors.New("oryne: this request has a body that can't be replayed after paying; use a bytes.Reader or strings.Reader")
	}

	emit(PaymentEvent{Type: "paying", Amount: display, Requirements: *requirements})
	rpc := &rpcClient{url: info.RPCURL, http: a.http}
	payload, err := signPayment(ctx, rpc, info.NetworkPassphrase, a.keypair, info.Agent.Wallet, *requirements, info.SimulationSource)
	if err != nil {
		return nil, err
	}
	header, err := EncodeHeader(payload)
	if err != nil {
		return nil, err
	}

	retry := req.Clone(ctx)
	if req.GetBody != nil {
		if retry.Body, err = req.GetBody(); err != nil {
			return nil, err
		}
	}
	retry.Header.Set(PaymentHeader, header)
	paid, err := a.http.Do(retry)
	if err != nil {
		return nil, err
	}

	var settlement *SettleResponse
	if receipt := paid.Header.Get(PaymentResponseHeader); receipt != "" {
		var parsed SettleResponse
		if DecodeHeader(receipt, &parsed) == nil {
			settlement = &parsed
		}
	}
	if paid.StatusCode == http.StatusPaymentRequired {
		body, _ := io.ReadAll(io.LimitReader(paid.Body, 1<<20))
		paid.Body.Close()
		reason := ""
		if settlement != nil {
			reason = settlement.ErrorReason
		}
		if reason == "" {
			var failure struct {
				Error string `json:"error"`
			}
			_ = json.Unmarshal(body, &failure)
			reason = failure.Error
		}
		if reason == "" {
			reason = "Payment was not accepted"
		}
		emit(PaymentEvent{Type: "refused", Amount: display, Requirements: *requirements, Settlement: settlement, Reason: reason, Source: RefusedByWallet})
		return nil, &PaymentRefusedError{Reason: reason, Source: RefusedByWallet, Requirements: *requirements}
	}
	if settlement != nil {
		emit(PaymentEvent{Type: "paid", Amount: display, Requirements: *requirements, Settlement: settlement})
	}
	return paid, nil
}

func parseUnits(text string) (int64, error) {
	var units int64
	if text == "" {
		return 0, errors.New("empty amount")
	}
	for _, r := range text {
		if r < '0' || r > '9' {
			return 0, errors.New("invalid amount")
		}
		next := units*10 + int64(r-'0')
		if next < units {
			return 0, errors.New("amount out of range")
		}
		units = next
	}
	return units, nil
}

// refusal is why this agent shouldn't sign the payment, or "" if it may.
func (a *Agent) refusal(ctx context.Context, target string, req PaymentRequirements, units int64, display, maxPrice string) string {
	if units <= 0 {
		return fmt.Sprintf("Asks a payment of %s", display)
	}
	if a.hasMax && units > a.maxPerRequest {
		return fmt.Sprintf("Asks %s, above this client's MaxPerRequest of %s", display, FromBaseUnits(a.maxPerRequest))
	}
	if maxPrice != "" {
		limit, err := ToBaseUnits(maxPrice)
		if err != nil {
			return fmt.Sprintf("Invalid max price %q", maxPrice)
		}
		if units > limit {
			return fmt.Sprintf("Asks %s, above the %s expected for this request", display, maxPrice)
		}
	}
	if reason := a.payees.refusal(target, req.PayTo, a.directory(ctx)); reason != "" {
		return reason
	}
	if a.beforePay != nil {
		if err := a.beforePay(PaymentCheck{URL: target, Requirements: req, Amount: display}); err != nil {
			if err.Error() == "" {
				return "Refused by BeforePay"
			}
			return err.Error()
		}
	}
	return ""
}

// ---------------------------------------------------------------- approvals

// RequestApproval asks the owner to approve a payment the mandate refused. It returns the pending approval.
func (a *Agent) RequestApproval(ctx context.Context, request ApprovalRequest) (*Approval, error) {
	var approval Approval
	if err := a.API(ctx, http.MethodPost, "/approvals", request, &approval); err != nil {
		return nil, err
	}
	return &approval, nil
}

// Approval fetches an approval's current state.
func (a *Agent) Approval(ctx context.Context, id string) (*Approval, error) {
	var approval Approval
	if err := a.API(ctx, http.MethodGet, "/approvals/"+url.PathEscape(id), nil, &approval); err != nil {
		return nil, err
	}
	return &approval, nil
}

// WaitForApproval polls until the owner decides or ctx ends. interval defaults to 3 seconds.
func (a *Agent) WaitForApproval(ctx context.Context, id string, interval time.Duration) (*Approval, error) {
	if interval <= 0 {
		interval = 3 * time.Second
	}
	for {
		approval, err := a.Approval(ctx, id)
		if err != nil || approval.Status != "pending" {
			return approval, err
		}
		select {
		case <-ctx.Done():
			return approval, ctx.Err()
		case <-time.After(interval):
		}
	}
}
