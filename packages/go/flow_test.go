package oryne

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// A fake Stellar RPC, Oryne API and paid service, so the whole payment runs offline.

type world struct {
	t       *testing.T
	v       vectors
	rpc     *httptest.Server
	api     *httptest.Server
	service *httptest.Server

	mu            sync.Mutex
	paymentHeader string
	apiAuth       []string
	serviceStatus int    // what the service answers to a paid request
	serviceReason string // receipt error reason when it refuses
	approvalPolls int
	network       string
	simulations   int
	directoryPay  string // who the fake directory says the service pays
}

func newWorld(t *testing.T) *world {
	t.Helper()
	w := &world{t: t, v: load(t), serviceStatus: 200, network: "stellar-testnet"}
	w.directoryPay = w.v.Payee
	unsigned := w.v.SignEntry[0] // legacy credentials, valid until 61000100

	w.rpc = httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		var call struct {
			Method string `json:"method"`
			Params struct {
				Transaction string `json:"transaction"`
			} `json:"params"`
		}
		_ = json.NewDecoder(r.Body).Decode(&call)
		var result any
		switch call.Method {
		case "getLedgerEntries":
			result = map[string]any{"entries": []map[string]string{{"xdr": w.v.AccountEntry.XDR}}}
		case "getLatestLedger":
			result = map[string]any{"sequence": unsigned.ValidUntil - defaultValidForLedgers}
		case "simulateTransaction":
			w.mu.Lock()
			w.simulations++
			w.mu.Unlock()
			if call.Params.Transaction == "" {
				result = map[string]any{"error": "no transaction"}
			} else {
				result = map[string]any{"results": []map[string]any{{"auth": []string{unsigned.Unsigned}}}}
			}
		default:
			http.Error(rw, "unknown method", 400)
			return
		}
		_ = json.NewEncoder(rw).Encode(map[string]any{"jsonrpc": "2.0", "id": 1, "result": result})
	}))

	w.api = httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		w.mu.Lock()
		w.apiAuth = append(w.apiAuth, r.Header.Get("x-oryne-agent"))
		w.mu.Unlock()
		switch {
		case r.URL.Path == "/v1/agent" && r.Method == "GET":
			_ = json.NewEncoder(rw).Encode(map[string]any{
				"agent":             map[string]any{"publicKey": w.v.AgentPublicKey, "wallet": w.v.Wallet, "name": "Test"},
				"network":           w.network,
				"rpcUrl":            w.rpc.URL,
				"networkPassphrase": w.v.Passphrase,
				"token":             w.v.Token,
				"simulationSource":  w.v.Source,
				"walletBalance":     "10",
			})
		case r.URL.Path == "/v1/agent/approvals" && r.Method == "POST":
			var in ApprovalRequest
			_ = json.NewDecoder(r.Body).Decode(&in)
			rw.WriteHeader(201)
			_ = json.NewEncoder(rw).Encode(Approval{ID: "apr_1", Status: "pending", Amount: in.Amount, Payee: in.PayTo, Description: in.Description})
		case r.URL.Path == "/v1/agent/approvals/apr_1":
			w.mu.Lock()
			w.approvalPolls++
			status := "pending"
			if w.approvalPolls >= 3 {
				status = "approved"
			}
			w.mu.Unlock()
			_ = json.NewEncoder(rw).Encode(Approval{ID: "apr_1", Status: status})
		case r.URL.Path == "/v1/services":
			_ = json.NewEncoder(rw).Encode(map[string]any{"services": []map[string]string{{"url": w.service.URL + "/data", "payTo": w.directoryPay}}})
		default:
			rw.WriteHeader(404)
			_ = json.NewEncoder(rw).Encode(map[string]string{"error": "Nothing here"})
		}
	}))

	w.service = httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		header := r.Header.Get(PaymentHeader)
		if header == "" {
			rw.WriteHeader(402)
			_ = json.NewEncoder(rw).Encode(map[string]any{"x402Version": 1, "accepts": []PaymentRequirements{{
				Scheme: "exact", Network: w.v.Requirements.Network, Asset: w.v.Token, PayTo: w.v.Payee, MaxAmountRequired: "80000", Resource: r.URL.String(),
			}}})
			return
		}
		w.mu.Lock()
		w.paymentHeader = header
		status, reason := w.serviceStatus, w.serviceReason
		w.mu.Unlock()
		receipt, _ := EncodeHeader(SettleResponse{Success: status == 200, Transaction: "txhash", Payer: w.v.Wallet, ErrorReason: reason})
		rw.Header().Set(PaymentResponseHeader, receipt)
		rw.WriteHeader(status)
		if status == 200 {
			body, _ := io.ReadAll(r.Body)
			_, _ = rw.Write([]byte("paid:" + string(body)))
		} else {
			_, _ = rw.Write([]byte(`{"error":"nope"}`))
		}
	}))
	t.Cleanup(func() { w.rpc.Close(); w.api.Close(); w.service.Close() })
	return w
}

func (w *world) agent(options Options) *Agent {
	w.t.Helper()
	options.Secret = w.v.AgentSecret
	options.APIURL = w.api.URL
	a, err := NewAgent(options)
	if err != nil {
		w.t.Fatal(err)
	}
	return a
}

func body(t *testing.T, res *http.Response) string {
	t.Helper()
	data, _ := io.ReadAll(res.Body)
	res.Body.Close()
	return string(data)
}

func TestAgentPaysA402(t *testing.T) {
	w := newWorld(t)
	var events []string
	agent := w.agent(Options{OnPayment: func(e PaymentEvent) { events = append(events, e.Type+":"+e.Amount) }})
	res, err := agent.Get(context.Background(), w.service.URL+"/data")
	if err != nil {
		t.Fatal(err)
	}
	if res.StatusCode != 200 || body(t, res) != "paid:" {
		t.Errorf("status %d", res.StatusCode)
	}
	if strings.Join(events, ",") != "paying:0.008,paid:0.008" {
		t.Errorf("events %v", events)
	}
	var payload PaymentPayload
	if err := DecodeHeader(w.paymentHeader, &payload); err != nil {
		t.Fatal(err)
	}
	// The entry the agent signed is exactly what the reference SDK signs.
	if payload.Payload.Authorization != w.v.SignEntry[0].Signed || payload.Payload.From != w.v.Wallet || payload.Network != "stellar-testnet" || payload.Scheme != "exact" || payload.X402Version != 1 {
		t.Errorf("payload %+v", payload)
	}
	if w.simulations != 1 {
		t.Errorf("%d simulations", w.simulations)
	}
	// Every call to the Oryne API is signed by the agent.
	for _, h := range w.apiAuth {
		if !strings.HasPrefix(h, w.v.AgentPublicKey+".") {
			t.Errorf("unsigned API call: %q", h)
		}
	}
}

func TestAgentReplaysTheBody(t *testing.T) {
	w := newWorld(t)
	req, _ := http.NewRequest("POST", w.service.URL+"/data", strings.NewReader("hello"))
	res, err := w.agent(Options{}).Do(req)
	if err != nil || body(t, res) != "paid:hello" {
		t.Fatalf("%v", err)
	}
}

func TestAgentLeavesOtherAnswersAlone(t *testing.T) {
	w := newWorld(t)
	plain := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) { _, _ = rw.Write([]byte("free")) }))
	defer plain.Close()
	res, err := w.agent(Options{}).Get(context.Background(), plain.URL)
	if err != nil || body(t, res) != "free" {
		t.Fatalf("%v", err)
	}

	// A 402 for a different network is handed back untouched.
	w.network = "stellar-mainnet"
	res, err = w.agent(Options{}).Get(context.Background(), w.service.URL+"/data")
	if err != nil || res.StatusCode != 402 || !strings.Contains(body(t, res), "accepts") {
		t.Fatalf("status %v err %v", res, err)
	}
	// And a 402 that is not a payment challenge.
	odd := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		rw.WriteHeader(402)
		_, _ = rw.Write([]byte("pay us somehow"))
	}))
	defer odd.Close()
	res, err = w.agent(Options{}).Get(context.Background(), odd.URL)
	if err != nil || res.StatusCode != 402 || body(t, res) != "pay us somehow" {
		t.Fatalf("%v", err)
	}
}

func refused(t *testing.T, err error) *PaymentRefusedError {
	t.Helper()
	var r *PaymentRefusedError
	if !errors.As(err, &r) {
		t.Fatalf("error %v; want PaymentRefusedError", err)
	}
	return r
}

func TestAgentRefusesBeforeSigning(t *testing.T) {
	w := newWorld(t)
	ctx := context.Background()
	cases := map[string]struct {
		options Options
		fetch   []FetchOption
		reason  string
	}{
		"max per request":   {Options{MaxPerRequest: "0.001"}, nil, "above this client's MaxPerRequest of 0.001"},
		"max price":         {Options{}, []FetchOption{WithMaxPrice("0.005")}, "above the 0.005 expected"},
		"payee not on list": {Options{Payees: OnlyPayees(w.v.Wallet)}, nil, "is not in this agent's allowed payees"},
		"hook": {Options{BeforePay: func(p PaymentCheck) error {
			if p.Amount != "0.008" || p.Requirements.PayTo != w.v.Payee {
				return errors.New("wrong check")
			}
			return errors.New("not today")
		}}, nil, "not today"},
	}
	for name, c := range cases {
		var seen []string
		c.options.OnPayment = func(e PaymentEvent) { seen = append(seen, e.Type) }
		_, err := w.agent(c.options).Get(ctx, w.service.URL+"/data", c.fetch...)
		r := refused(t, err)
		if r.Source != RefusedByClient || !strings.Contains(r.Reason, c.reason) {
			t.Errorf("%s: %+v", name, r)
		}
		if strings.Join(seen, ",") != "refused" {
			t.Errorf("%s: events %v", name, seen)
		}
	}
	if w.simulations != 0 || w.paymentHeader != "" {
		t.Error("something was signed although every payment was refused")
	}
}

func TestAgentPayeeRules(t *testing.T) {
	w := newWorld(t)
	ctx := context.Background()
	// Allowed by an explicit list, and by the directory (which lists this service at the right address).
	for name, rule := range map[string]PayeeRule{"list": OnlyPayees(w.v.Payee), "directory": DirectoryPayees()} {
		res, err := w.agent(Options{Payees: rule}).Get(ctx, w.service.URL+"/data")
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		res.Body.Close()
	}
	// The directory says this service pays someone else: refused.
	w.directoryPay = w.v.Wallet // the directory now lists a different address than the 402 asks for
	_, err := w.agent(Options{Payees: DirectoryPayees()}).Get(ctx, w.service.URL+"/data")
	if r := refused(t, err); !strings.Contains(r.Reason, "directory listing pays") {
		t.Errorf("%q", r.Reason)
	}
}

func TestWalletRefusal(t *testing.T) {
	w := newWorld(t)
	w.serviceStatus, w.serviceReason = 402, "OverBudget"
	var last PaymentEvent
	_, err := w.agent(Options{OnPayment: func(e PaymentEvent) { last = e }}).Get(context.Background(), w.service.URL+"/data")
	r := refused(t, err)
	if r.Source != RefusedByWallet || r.Reason != "OverBudget" || r.Requirements.PayTo != w.v.Payee {
		t.Errorf("%+v", r)
	}
	if last.Type != "refused" || last.Source != RefusedByWallet {
		t.Errorf("%+v", last)
	}
}

func TestAPIErrorsAndMe(t *testing.T) {
	w := newWorld(t)
	agent := w.agent(Options{})
	info, err := agent.Me(context.Background())
	if err != nil || info.Agent.Wallet != w.v.Wallet || info.Token != w.v.Token {
		t.Fatalf("%+v %v", info, err)
	}
	var apiErr *APIError
	if err := agent.API(context.Background(), "GET", "/nope", nil, nil); !errors.As(err, &apiErr) || apiErr.Status != 404 || apiErr.Message != "Nothing here" {
		t.Errorf("%v", err)
	}
	if _, err := NewAgent(Options{Secret: "nonsense"}); err == nil {
		t.Error("a bad secret was accepted")
	}
}

func TestApprovals(t *testing.T) {
	w := newWorld(t)
	agent := w.agent(Options{})
	ctx := context.Background()
	pending, err := agent.RequestApproval(ctx, ApprovalRequest{PayTo: w.v.Payee, Amount: "5", Description: "big report"})
	if err != nil || pending.Status != "pending" || pending.Amount != "5" {
		t.Fatalf("%+v %v", pending, err)
	}
	done, err := agent.WaitForApproval(ctx, pending.ID, time.Millisecond)
	if err != nil || done.Status != "approved" {
		t.Errorf("%+v %v", done, err)
	}
	// Waiting stops when the caller gives up.
	w.approvalPolls = -1000
	timeout, cancel := context.WithTimeout(ctx, 30*time.Millisecond)
	defer cancel()
	if _, err := agent.WaitForApproval(timeout, pending.ID, 5*time.Millisecond); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("%v", err)
	}
}

func TestRPCErrors(t *testing.T) {
	w := newWorld(t)
	// A simulation that fails names the contract error.
	failing := httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		var call struct{ Method string }
		_ = json.NewDecoder(r.Body).Decode(&call)
		results := map[string]any{
			"getLedgerEntries":    map[string]any{"entries": []map[string]string{{"xdr": w.v.AccountEntry.XDR}}},
			"getLatestLedger":     map[string]any{"sequence": 5},
			"simulateTransaction": map[string]any{"error": "HostError: Error(Contract, #7)"},
		}
		_ = json.NewEncoder(rw).Encode(map[string]any{"result": results[call.Method]})
	}))
	defer failing.Close()
	rpc := &rpcClient{url: failing.URL, http: http.DefaultClient}
	_, err := signPayment(context.Background(), rpc, w.v.Passphrase, agentFrom(t, w.v), w.v.Wallet,
		PaymentRequirements{Network: "stellar-testnet", Asset: w.v.Token, PayTo: w.v.Payee, MaxAmountRequired: "80000"}, w.v.Source)
	var stellar *StellarError
	if !errors.As(err, &stellar) || stellar.ContractError != "OverPerTxLimit" {
		t.Errorf("%v", err)
	}
	// An unreachable RPC is reported, not hidden.
	dead := &rpcClient{url: "http://127.0.0.1:1", http: &http.Client{Timeout: time.Second}}
	if _, err := dead.latestLedger(context.Background()); err == nil {
		t.Error("an unreachable RPC succeeded")
	}
	// A missing amount is refused.
	if _, err := signPayment(context.Background(), rpc, w.v.Passphrase, agentFrom(t, w.v), w.v.Wallet, PaymentRequirements{MaxAmountRequired: "0"}, w.v.Source); err == nil {
		t.Error("a zero amount was signed")
	}
}

// ------------------------------------------------------------------ merchant

type facilitator struct {
	*httptest.Server
	mu      sync.Mutex
	settled []map[string]json.RawMessage
	infoHit int
}

func newFacilitator(t *testing.T, v vectors, reply func() (int, any)) *facilitator {
	f := &facilitator{}
	f.Server = httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/info":
			f.mu.Lock()
			f.infoHit++
			f.mu.Unlock()
			_ = json.NewEncoder(rw).Encode(map[string]any{"network": v.Requirements.Network, "token": v.Token, "tokenDecimals": 7})
		case "/v1/x402/settle":
			var in map[string]json.RawMessage
			_ = json.NewDecoder(r.Body).Decode(&in)
			f.mu.Lock()
			f.settled = append(f.settled, in)
			f.mu.Unlock()
			status, answer := reply()
			rw.WriteHeader(status)
			_ = json.NewEncoder(rw).Encode(answer)
		default:
			rw.WriteHeader(404)
		}
	}))
	t.Cleanup(f.Close)
	return f
}

func validHeader(t *testing.T) string {
	h, err := EncodeHeader(PaymentPayload{X402Version: 1, Scheme: "exact", Network: "stellar-testnet", Payload: paymentSigning{From: "C", Authorization: "AAAA"}})
	if err != nil {
		t.Fatal(err)
	}
	return h
}

func TestPaywallMiddleware(t *testing.T) {
	v := load(t)
	f := newFacilitator(t, v, func() (int, any) {
		return 200, SettleResponse{Success: true, Transaction: "txhash", Payer: v.Wallet}
	})
	paywall, err := NewPaywall(PaywallOptions{PayTo: v.Payee, Facilitator: f.URL + "/v1/x402"})
	if err != nil {
		t.Fatal(err)
	}
	var seen SettleResponse
	handler := paywall.Middleware("0.05", "Search results")(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		seen, _ = SettlementFrom(r.Context())
		_, _ = rw.Write([]byte("the data"))
	}))
	server := httptest.NewServer(handler)
	defer server.Close()

	// Unpaid: 402 with the price.
	res, _ := http.Get(server.URL + "/search?q=x")
	var challenge struct {
		X402Version int                   `json:"x402Version"`
		Error       string                `json:"error"`
		Accepts     []PaymentRequirements `json:"accepts"`
	}
	_ = json.NewDecoder(res.Body).Decode(&challenge)
	res.Body.Close()
	if res.StatusCode != 402 || challenge.Error != "Payment required" || len(challenge.Accepts) != 1 {
		t.Fatalf("%d %+v", res.StatusCode, challenge)
	}
	a := challenge.Accepts[0]
	if a.MaxAmountRequired != v.Requirements.MaxAmountRequired || a.PayTo != v.Payee || a.Asset != v.Token || a.Network != v.Requirements.Network ||
		a.Description != "Search results" || a.Facilitator != f.URL+"/v1/x402" || a.Resource != server.URL+"/search?q=x" {
		t.Errorf("%+v", a)
	}

	// Paid: settled through the facilitator, then the handler runs.
	req, _ := http.NewRequest("GET", server.URL+"/search?q=x", nil)
	req.Header.Set(PaymentHeader, validHeader(t))
	res, _ = http.DefaultClient.Do(req)
	data, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if res.StatusCode != 200 || string(data) != "the data" || seen.Transaction != "txhash" {
		t.Fatalf("%d %s %+v", res.StatusCode, data, seen)
	}
	var receipt SettleResponse
	if DecodeHeader(res.Header.Get(PaymentResponseHeader), &receipt) != nil || !receipt.Success {
		t.Error("no receipt")
	}
	if len(f.settled) != 1 || !strings.Contains(string(f.settled[0]["paymentRequirements"]), `"payTo":"`+v.Payee+`"`) {
		t.Errorf("the facilitator was told %v", f.settled)
	}
	if f.infoHit != 1 {
		t.Errorf("the network was looked up %d times", f.infoHit)
	}

	// A garbage header is refused without bothering the facilitator.
	req.Header.Set(PaymentHeader, "%%%")
	res, _ = http.DefaultClient.Do(req)
	res.Body.Close()
	if res.StatusCode != 402 || len(f.settled) != 1 {
		t.Errorf("garbage header: %d", res.StatusCode)
	}
}

func TestPaywallRefusals(t *testing.T) {
	v := load(t)
	for name, c := range map[string]struct {
		status int
		answer any
		reason string
	}{
		"contract refused":  {200, SettleResponse{ErrorReason: "OverBudget"}, "OverBudget"},
		"no reason":         {200, SettleResponse{}, "Payment was not accepted"},
		"facilitator error": {500, map[string]string{"error": "boom"}, "Facilitator 500"},
		"unreadable":        {200, "not an object", "unreadable"},
	} {
		f := newFacilitator(t, v, func() (int, any) { return c.status, c.answer })
		paywall, _ := NewPaywall(PaywallOptions{PayTo: v.Payee, Facilitator: f.URL + "/v1/x402/", Network: "stellar-testnet", Asset: v.Token})
		result, err := paywall.Handle(context.Background(), "0.05", "https://x.test/a", validHeader(t), "")
		if err != nil || result.Paid || result.Status != 402 || !strings.Contains(result.Body["error"].(string), c.reason) {
			t.Errorf("%s: %+v %v", name, result, err)
		}
		if f.infoHit != 0 {
			t.Errorf("%s: asked for network info although it was given", name)
		}
	}

	// A facilitator that is down.
	paywall, _ := NewPaywall(PaywallOptions{PayTo: v.Payee, Facilitator: "http://127.0.0.1:1/v1/x402", Network: "stellar-testnet", Asset: v.Token, HTTPClient: &http.Client{Timeout: time.Second}})
	result, _ := paywall.Handle(context.Background(), "0.05", "https://x.test/a", validHeader(t), "")
	if result.Paid || !strings.Contains(result.Body["error"].(string), "Facilitator unreachable") {
		t.Errorf("%+v", result)
	}

	// Without the network given, a facilitator that can't say makes the paywall unavailable, not open.
	paywall, _ = NewPaywall(PaywallOptions{PayTo: v.Payee, Facilitator: "http://127.0.0.1:1/v1/x402", HTTPClient: &http.Client{Timeout: time.Second}})
	rec := httptest.NewRecorder()
	called := false
	paywall.Middleware("1", "")(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { called = true })).
		ServeHTTP(rec, httptest.NewRequest("GET", "/x", nil))
	if rec.Code != 503 || called {
		t.Errorf("an unreachable facilitator answered %d (handler called: %v)", rec.Code, called)
	}
	if _, err := NewPaywall(PaywallOptions{}); err == nil {
		t.Error("an empty paywall was accepted")
	}
}

func TestPaywallPricing(t *testing.T) {
	v := load(t)
	paywall, _ := NewPaywall(PaywallOptions{PayTo: v.Payee, Facilitator: "http://x.test/v1/x402", Network: "stellar-testnet", Asset: v.Token, Decimals: 6})
	r, err := paywall.Requirements(context.Background(), "1.5", "https://x.test/a", "")
	if err != nil || r.MaxAmountRequired != "1500000" {
		t.Errorf("%+v %v", r, err)
	}
	if _, err := paywall.Requirements(context.Background(), "-1", "https://x.test/a", ""); err == nil {
		t.Error("a negative price was accepted")
	}
	proxied := httptest.NewRequest("GET", "/a?b=1", nil)
	proxied.Host = "shop.example.com"
	proxied.Header.Set("X-Forwarded-Proto", "https, http")
	if got := resourceURL(proxied); got != "https://shop.example.com/a?b=1" {
		t.Errorf("%s", got)
	}
}
