package oryne

import (
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/url"
	"os"
	"testing"
)

// These tests check this package against vectors made by the reference SDK
// (packages/fixtures/conformance.json). Every Oryne SDK passes the same ones.

type vectors struct {
	Passphrase        string `json:"passphrase"`
	AgentSecret       string `json:"agentSecret"`
	AgentPublicKey    string `json:"agentPublicKey"`
	AgentPublicKeyHex string `json:"agentPublicKeyHex"`
	Wallet            string `json:"wallet"`
	WalletHex         string `json:"walletHex"`
	Token             string `json:"token"`
	Payee             string `json:"payee"`
	Source            string `json:"source"`
	Units             struct {
		Valid     [][2]string `json:"valid"`
		Invalid   []string    `json:"invalid"`
		Format    [][2]string `json:"format"`
		Decimals6 [][2]string `json:"decimals6"`
	} `json:"units"`
	ContractErrors []struct {
		Message string  `json:"message"`
		Name    *string `json:"name"`
	} `json:"contractErrors"`
	AgentSignatureScval struct {
		PublicKeyHex string `json:"publicKeyHex"`
		SignatureHex string `json:"signatureHex"`
		XDR          string `json:"xdr"`
	} `json:"agentSignatureScval"`
	TransferTx []struct {
		Sequence int64  `json:"sequence"`
		Amount   int64  `json:"amount"`
		MaxTime  uint64 `json:"maxTime"`
		XDR      string `json:"xdr"`
	} `json:"transferTx"`
	SignEntry []struct {
		Name       string `json:"name"`
		Unsigned   string `json:"unsigned"`
		ValidUntil uint32 `json:"validUntil"`
		Signed     string `json:"signed"`
	} `json:"signEntry"`
	APIAuth struct {
		Method    string `json:"method"`
		Pathname  string `json:"pathname"`
		Timestamp int64  `json:"timestamp"`
		Header    string `json:"header"`
	} `json:"apiAuth"`
	Connect struct {
		Secret  string `json:"secret"`
		Options struct {
			ClientID     string   `json:"clientId"`
			RedirectURI  string   `json:"redirectUri"`
			PerTx        string   `json:"perTx"`
			Budget       string   `json:"budget"`
			WindowDays   float64  `json:"windowDays"`
			Payees       []string `json:"payees"`
			ExpiresAt    int64    `json:"expiresAt"`
			Name         string   `json:"name"`
			State        string   `json:"state"`
			DashboardURL string   `json:"dashboardUrl"`
		} `json:"options"`
		Path      string            `json:"path"`
		Origin    string            `json:"origin"`
		Query     map[string]string `json:"query"`
		PublicKey string            `json:"publicKey"`
		Callbacks []struct {
			URL    string `json:"url"`
			State  string `json:"state"`
			Result *struct {
				Wallet string  `json:"wallet"`
				Agent  string  `json:"agent"`
				Tx     *string `json:"tx"`
			} `json:"result"`
			Error string `json:"error"`
		} `json:"callbacks"`
	} `json:"connect"`
	Headers struct {
		Object map[string]any `json:"object"`
		Base64 string         `json:"base64"`
	} `json:"headers"`
	Requirements struct {
		Network           string `json:"network"`
		Asset             string `json:"asset"`
		PayTo             string `json:"payTo"`
		Price             string `json:"price"`
		MaxAmountRequired string `json:"maxAmountRequired"`
	} `json:"requirements"`
	AccountEntry struct {
		XDR      string `json:"xdr"`
		Sequence int64  `json:"sequence"`
	} `json:"accountEntry"`
}

func load(t testing.TB) vectors {
	t.Helper()
	data, err := os.ReadFile("../fixtures/conformance.json")
	if err != nil {
		t.Fatal(err)
	}
	var v vectors
	if err := json.Unmarshal(data, &v); err != nil {
		t.Fatal(err)
	}
	return v
}

func agentFrom(t testing.TB, v vectors) *Keypair {
	t.Helper()
	k, err := KeypairFromSecret(v.AgentSecret)
	if err != nil {
		t.Fatal(err)
	}
	return k
}

func TestUnits(t *testing.T) {
	v := load(t)
	for _, c := range v.Units.Valid {
		got, err := ToBaseUnits(c[0])
		if err != nil || itoa(got) != c[1] {
			t.Errorf("ToBaseUnits(%q) = %d, %v; want %s", c[0], got, err, c[1])
		}
	}
	for _, bad := range v.Units.Invalid {
		if got, err := ToBaseUnits(bad); err == nil {
			t.Errorf("ToBaseUnits(%q) = %d; want an error", bad, got)
		}
	}
	for _, c := range v.Units.Format {
		var units int64
		_, _ = fmtSscan(c[0], &units)
		if got := FromBaseUnits(units); got != c[1] {
			t.Errorf("FromBaseUnits(%s) = %q; want %q", c[0], got, c[1])
		}
	}
	for _, c := range v.Units.Decimals6 {
		got, err := ToBaseUnits(c[0], 6)
		if err != nil || itoa(got) != c[1] {
			t.Errorf("ToBaseUnits(%q, 6) = %d, %v; want %s", c[0], got, err, c[1])
		}
	}
	if FromBaseUnits(-80000) != "-0.008" {
		t.Errorf("negative amounts: %q", FromBaseUnits(-80000))
	}
}

func TestKeys(t *testing.T) {
	v := load(t)
	k := agentFrom(t, v)
	if k.PublicKey() != v.AgentPublicKey {
		t.Errorf("public key %s; want %s", k.PublicKey(), v.AgentPublicKey)
	}
	if hex.EncodeToString(k.raw()) != v.AgentPublicKeyHex {
		t.Error("raw public key differs")
	}
	if k.Secret() != v.AgentSecret {
		t.Error("secret does not round trip")
	}
	wallet, err := parseAddress(v.Wallet)
	if err != nil || !wallet.contract || hex.EncodeToString(wallet.key[:]) != v.WalletHex || wallet.String() != v.Wallet {
		t.Errorf("wallet address did not round trip: %+v %v", wallet, err)
	}
	for _, bad := range []string{"", "G", v.Wallet[:len(v.Wallet)-1] + "A", "not a key", v.AgentSecret} {
		if IsAddress(bad) {
			t.Errorf("IsAddress(%q) = true", bad)
		}
	}
	if !IsAddress(v.Payee) || !IsAddress(v.Wallet) {
		t.Error("valid addresses refused")
	}
	if _, err := KeypairFromSecret(v.AgentPublicKey); err == nil {
		t.Error("a public key was accepted as a secret")
	}
}

func TestContractErrorNames(t *testing.T) {
	for _, c := range load(t).ContractErrors {
		got, ok := ContractErrorName(c.Message)
		switch {
		case c.Name == nil && ok:
			t.Errorf("%q named %q; want no name", c.Message, got)
		case c.Name != nil && (!ok || got != *c.Name):
			t.Errorf("%q named %q (%v); want %q", c.Message, got, ok, *c.Name)
		}
	}
	err := newStellarError("Simulation failed", "HostError: Error(Contract, #8)")
	if err.Error() != "Simulation failed: OverBudget" {
		t.Errorf("StellarError says %q", err.Error())
	}
}

func TestAgentSignatureScVal(t *testing.T) {
	c := load(t).AgentSignatureScval
	pub, _ := hex.DecodeString(c.PublicKeyHex)
	sig, _ := hex.DecodeString(c.SignatureHex)
	if got := base64.StdEncoding.EncodeToString(agentSignatureScVal(pub, sig)); got != c.XDR {
		t.Errorf("agent signature\n got %s\nwant %s", got, c.XDR)
	}
}

func TestTransferTransaction(t *testing.T) {
	v := load(t)
	for _, c := range v.TransferTx {
		got, err := transferTransaction(v.Source, c.Sequence, v.Token, v.Wallet, v.Payee, c.Amount, c.MaxTime)
		if err != nil || got != c.XDR {
			t.Errorf("transaction for sequence %d\n got %s (%v)\nwant %s", c.Sequence, got, err, c.XDR)
		}
	}
}

func TestSignAuthEntry(t *testing.T) {
	v := load(t)
	agent := agentFrom(t, v)
	for _, c := range v.SignEntry {
		got, err := signAuthEntry(c.Unsigned, agent, c.ValidUntil, v.Passphrase)
		if err != nil || got != c.Signed {
			t.Errorf("%s\n got %s (%v)\nwant %s", c.Name, got, err, c.Signed)
		}
		// A signed entry is not signed twice.
		if _, err := signAuthEntry(c.Signed, agent, c.ValidUntil, v.Passphrase); err == nil {
			t.Errorf("%s: an already signed entry was signed again", c.Name)
		}
	}
	if _, err := signAuthEntry("not base64!", agent, 1, v.Passphrase); err == nil {
		t.Error("garbage was accepted")
	}
}

func TestAccountSequence(t *testing.T) {
	v := load(t)
	got, err := accountSequence(v.AccountEntry.XDR)
	if err != nil || got != v.AccountEntry.Sequence {
		t.Errorf("sequence %d (%v); want %d", got, err, v.AccountEntry.Sequence)
	}
	if _, err := accountSequence("AAAA"); err == nil {
		t.Error("a short entry was accepted")
	}
	if key, err := accountLedgerKey(v.Source); err != nil || key == "" {
		t.Errorf("ledger key: %q %v", key, err)
	}
}

func TestAPIAuthHeader(t *testing.T) {
	v := load(t)
	c := v.APIAuth
	if got := apiAuthHeader(agentFrom(t, v), c.Method, c.Pathname, c.Timestamp); got != c.Header {
		t.Errorf("header\n got %s\nwant %s", got, c.Header)
	}
}

func TestHeaders(t *testing.T) {
	v := load(t)
	var decoded map[string]any
	if err := DecodeHeader(v.Headers.Base64, &decoded); err != nil {
		t.Fatal(err)
	}
	want, _ := json.Marshal(v.Headers.Object)
	got, _ := json.Marshal(decoded)
	if string(got) != string(want) {
		t.Errorf("decoded %s; want %s", got, want)
	}
	encoded, err := EncodeHeader(v.Headers.Object)
	if err != nil {
		t.Fatal(err)
	}
	var again map[string]any
	if err := DecodeHeader(encoded, &again); err != nil {
		t.Fatal(err)
	}
	if g, _ := json.Marshal(again); string(g) != string(want) {
		t.Errorf("round trip %s; want %s", g, want)
	}
	if DecodeHeader("%%%", &again) == nil {
		t.Error("garbage header decoded")
	}
}

func TestConnectURL(t *testing.T) {
	v := load(t)
	o := v.Connect.Options
	c, err := ConnectWithOryne(ConnectOptions{
		ClientID: o.ClientID, RedirectURI: o.RedirectURI, PerTx: o.PerTx, Budget: o.Budget,
		WindowDays: o.WindowDays, Payees: o.Payees, ExpiresAt: o.ExpiresAt, Name: o.Name,
		State: o.State, Secret: v.Connect.Secret, DashboardURL: o.DashboardURL,
	})
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := url.Parse(c.URL)
	if err != nil {
		t.Fatal(err)
	}
	if parsed.Scheme+"://"+parsed.Host != v.Connect.Origin || parsed.Path != v.Connect.Path {
		t.Errorf("address %s", c.URL)
	}
	got := map[string]string{}
	for key, values := range parsed.Query() {
		got[key] = values[0]
	}
	if len(got) != len(v.Connect.Query) {
		t.Errorf("query %v; want %v", got, v.Connect.Query)
	}
	for key, want := range v.Connect.Query {
		if got[key] != want {
			t.Errorf("query %s = %q; want %q", key, got[key], want)
		}
	}
	if c.PublicKey != v.Connect.PublicKey || c.State != o.State || c.Secret != v.Connect.Secret {
		t.Error("connection fields differ")
	}
}

func TestConnectValidation(t *testing.T) {
	base := ConnectOptions{ClientID: "app_1", RedirectURI: "https://example.com/cb", PerTx: "2", Budget: "50"}
	if c, err := ConnectWithOryne(base); err != nil || len(c.State) != 32 || c.Secret[0] != 'S' {
		t.Fatalf("defaults: %+v %v", c, err)
	}
	other, _ := ConnectWithOryne(base)
	again, _ := ConnectWithOryne(base)
	if other.Secret == again.Secret {
		t.Error("two connections shared a key")
	}
	for name, change := range map[string]func(*ConnectOptions){
		"zero per tx":     func(o *ConnectOptions) { o.PerTx = "0" },
		"per tx > budget": func(o *ConnectOptions) { o.PerTx = "60" },
		"words":           func(o *ConnectOptions) { o.Budget = "lots" },
		"no client":       func(o *ConnectOptions) { o.ClientID = "" },
		"no redirect":     func(o *ConnectOptions) { o.RedirectURI = "" },
		"negative window": func(o *ConnectOptions) { o.WindowDays = -1 },
	} {
		options := base
		change(&options)
		if _, err := ConnectWithOryne(options); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
}

func TestConnectCallbacks(t *testing.T) {
	v := load(t)
	for _, c := range v.Connect.Callbacks {
		got, err := ParseConnectCallback(c.URL, c.State)
		switch {
		case c.Result != nil:
			if err != nil || got.Wallet != c.Result.Wallet || got.Agent != c.Result.Agent {
				t.Errorf("%s: %+v %v", c.URL, got, err)
			} else if (c.Result.Tx == nil && got.Tx != "") || (c.Result.Tx != nil && got.Tx != *c.Result.Tx) {
				t.Errorf("%s: tx %q", c.URL, got.Tx)
			}
		case c.Error == "state_mismatch":
			if err != ErrStateMismatch {
				t.Errorf("%s: %v; want a state mismatch", c.URL, err)
			}
		default:
			ce, ok := err.(*ConnectError)
			if !ok || ce.Code != c.Error {
				t.Errorf("%s: %v; want ConnectError %s", c.URL, err, c.Error)
			}
		}
	}
	if _, err := ParseConnectCallback(v.Connect.Callbacks[0].URL, ""); err != ErrStateMismatch {
		t.Error("an empty expected state was accepted")
	}
}

func TestCompleteConnection(t *testing.T) {
	v := load(t)
	cb := v.Connect.Callbacks[0]
	agent, err := CompleteConnection(cb.URL, cb.State, v.Connect.Secret, "https://api.example.test")
	if err != nil || agent.Wallet != v.Wallet || agent.PublicKey() != v.AgentPublicKey {
		t.Fatalf("%+v %v", agent, err)
	}
	other, _ := RandomKeypair()
	if _, err := CompleteConnection(cb.URL, cb.State, other.Secret(), ""); err == nil {
		t.Error("a secret for a different agent was accepted")
	}
}
