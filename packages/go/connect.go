package oryne

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
)

// "Connect with Oryne", for apps. Your app makes an agent key of its own and
// sends the user to Oryne to approve it with limits. The user signs it onto
// their wallet; the contract enforces the limits. You never see their money or
// their keys, and they can pause or remove your app at any time.
//
//	c, _ := oryne.ConnectWithOryne(oryne.ConnectOptions{ClientID: id, RedirectURI: cb, PerTx: "2", Budget: "50"})
//	// store c.Secret and c.State for this user, then redirect them to c.URL
//	// ...they approve, and Oryne sends them to RedirectURI
//	agent, _ := oryne.CompleteConnection(callbackURL, c.State, c.Secret, "")
//	resp, _ := agent.Get(ctx, "https://paid.example.com/data")

// DefaultDashboardURL is where users approve connections.
const DefaultDashboardURL = "https://pay.oryne.org"

// ConnectOptions describe the connection an app asks for.
type ConnectOptions struct {
	// ClientID is your app's client ID, from the developer console under Apps.
	ClientID string
	// RedirectURI is where Oryne sends the user afterwards. It must be one of the
	// addresses registered for the app.
	RedirectURI string
	// PerTx is the most the app can pay in one payment, in USDC.
	PerTx string
	// Budget is the most the app can pay per period, in USDC.
	Budget string
	// WindowDays is the period for the budget, in days. Defaults to 30.
	WindowDays float64
	// Payees are the Stellar addresses the app may pay. Leave empty to allow any service.
	Payees []string
	// ExpiresAt is the Unix time (seconds) when the connection stops working. Zero means no end date.
	ExpiresAt int64
	// Name is what to call this connection in the user's dashboard. Defaults to your app's name.
	Name string
	// State is an unguessable value you keep per user and check on return. Made for you if empty.
	State string
	// Secret reuses a key you already made, instead of a new one.
	Secret string
	// DashboardURL defaults to https://pay.oryne.org.
	DashboardURL string
}

// Connection is a started connection.
type Connection struct {
	// URL is where to send the user.
	URL string
	// Secret is the new agent's secret key. Keep it server-side, per user; it is not stored anywhere else.
	Secret string
	// PublicKey is the agent's G... key.
	PublicKey string
	// State: keep it and pass it to CompleteConnection to check the user came back from your request.
	State string
}

// ConnectResult is what Oryne returns when the user approved.
type ConnectResult struct {
	// Wallet is the user's wallet (C...).
	Wallet string
	// Agent is the agent key that was connected (G...).
	Agent string
	// Tx is the transaction that added it, when Oryne reports it.
	Tx string
}

// ConnectError means the user said no, or the connection failed. Code is
// "access_denied" when they declined.
type ConnectError struct{ Code string }

func (e *ConnectError) Error() string {
	if e.Code == "access_denied" {
		return "the user declined to connect their wallet"
	}
	return "connecting failed: " + e.Code
}

// ErrStateMismatch means the callback did not start from your app's request.
var ErrStateMismatch = errors.New("the state does not match: this did not start from your app")

func positiveAmount(value, field string) (string, error) {
	text := strings.TrimSpace(value)
	units, err := ToBaseUnits(text)
	if err != nil || units <= 0 {
		return "", fmt.Errorf("%s must be a positive amount like \"2\" or \"0.5\"", field)
	}
	return text, nil
}

// ConnectWithOryne starts a connection: it makes the agent key and the address to send the user to.
func ConnectWithOryne(options ConnectOptions) (*Connection, error) {
	if options.ClientID == "" {
		return nil, errors.New("ClientID is required")
	}
	if options.RedirectURI == "" {
		return nil, errors.New("RedirectURI is required")
	}
	perTx, err := positiveAmount(options.PerTx, "PerTx")
	if err != nil {
		return nil, err
	}
	budget, err := positiveAmount(options.Budget, "Budget")
	if err != nil {
		return nil, err
	}
	perTxUnits, _ := ToBaseUnits(perTx)
	budgetUnits, _ := ToBaseUnits(budget)
	if perTxUnits > budgetUnits {
		return nil, errors.New("PerTx cannot exceed Budget")
	}
	windowDays := options.WindowDays
	if windowDays == 0 {
		windowDays = 30
	}
	if windowDays < 0 {
		return nil, errors.New("WindowDays must be positive")
	}

	var keypair *Keypair
	if options.Secret != "" {
		keypair, err = KeypairFromSecret(options.Secret)
	} else {
		keypair, err = RandomKeypair()
	}
	if err != nil {
		return nil, err
	}
	state := options.State
	if state == "" {
		buf := make([]byte, 16)
		if _, err := rand.Read(buf); err != nil {
			return nil, err
		}
		state = hex.EncodeToString(buf)
	}
	dashboard := options.DashboardURL
	if dashboard == "" {
		dashboard = DefaultDashboardURL
	}
	target, err := url.Parse(dashboard)
	if err != nil {
		return nil, err
	}
	target.Path = "/app/connect"
	query := url.Values{}
	query.Set("client_id", options.ClientID)
	query.Set("redirect_uri", options.RedirectURI)
	query.Set("agent", keypair.PublicKey())
	query.Set("per_tx", perTx)
	query.Set("budget", budget)
	query.Set("window_days", strconv.FormatFloat(windowDays, 'f', -1, 64))
	if len(options.Payees) > 0 {
		query.Set("payees", strings.Join(options.Payees, ","))
	}
	if options.ExpiresAt > 0 {
		query.Set("expires", strconv.FormatInt(options.ExpiresAt, 10))
	}
	if options.Name != "" {
		query.Set("name", options.Name)
	}
	query.Set("state", state)
	target.RawQuery = query.Encode()
	return &Connection{URL: target.String(), Secret: keypair.Secret(), PublicKey: keypair.PublicKey(), State: state}, nil
}

// ParseConnectCallback reads the address the user was sent back to. It returns
// *ConnectError if they declined and ErrStateMismatch if state is not what you
// stored, which means the request didn't start from your app.
func ParseConnectCallback(callbackURL, expectedState string) (*ConnectResult, error) {
	parsed, err := url.Parse(callbackURL)
	if err != nil {
		return nil, err
	}
	query := parsed.Query()
	if expectedState == "" || subtle.ConstantTimeCompare([]byte(query.Get("state")), []byte(expectedState)) != 1 {
		return nil, ErrStateMismatch
	}
	if code := query.Get("error"); code != "" {
		return nil, &ConnectError{Code: code}
	}
	wallet, agent := query.Get("wallet"), query.Get("agent")
	if wallet == "" || agent == "" {
		return nil, &ConnectError{Code: "invalid_response"}
	}
	return &ConnectResult{Wallet: wallet, Agent: agent, Tx: query.Get("tx")}, nil
}

// ConnectedAgent is an Agent connected to a user's wallet.
type ConnectedAgent struct {
	*Agent
	// Wallet is the user's wallet (C...).
	Wallet string
}

// CompleteConnection finishes a connection and returns an agent that pays from
// the user's wallet, inside the limits they approved. secret must be the one
// from ConnectWithOryne for this user. apiURL may be empty for the default.
func CompleteConnection(callbackURL, state, secret, apiURL string) (*ConnectedAgent, error) {
	result, err := ParseConnectCallback(callbackURL, state)
	if err != nil {
		return nil, err
	}
	agent, err := NewAgent(Options{Secret: secret, APIURL: apiURL})
	if err != nil {
		return nil, err
	}
	if agent.PublicKey() != result.Agent {
		return nil, errors.New("the secret does not belong to the connected agent")
	}
	return &ConnectedAgent{Agent: agent, Wallet: result.Wallet}, nil
}
