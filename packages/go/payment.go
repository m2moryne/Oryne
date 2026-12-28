package oryne

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strconv"
)

// The payment format Oryne speaks, modelled on x402.
//
//  1. A service answers 402 Payment Required with payment requirements.
//  2. The agent signs a Soroban authorization entry for
//     token.transfer(from = its wallet, to = payTo, amount) with its own key and
//     retries with the X-PAYMENT header.
//  3. The service hands the payload to a facilitator, which submits the
//     transfer. The wallet contract's __check_auth enforces the mandate.
//
// The agent's key never leaves the agent, and the facilitator can't change the
// payee or amount: they are inside what the agent signed.

const (
	x402Version           = 1
	scheme                = "exact"
	PaymentHeader         = "X-PAYMENT"
	PaymentResponseHeader = "X-PAYMENT-RESPONSE"
	// defaultValidForLedgers is how long a signed payment stays valid (about 5 seconds a ledger).
	defaultValidForLedgers = 24
)

// PaymentRequirements is what a service asks for, as in a 402's "accepts".
type PaymentRequirements struct {
	Scheme string `json:"scheme"`
	// Network is "stellar-testnet" or "stellar-mainnet".
	Network string `json:"network"`
	// Asset is the token contract ID.
	Asset string `json:"asset"`
	// MaxAmountRequired is in base units, as a decimal string.
	MaxAmountRequired string `json:"maxAmountRequired"`
	PayTo             string `json:"payTo"`
	Resource          string `json:"resource,omitempty"`
	Description       string `json:"description,omitempty"`
	// Facilitator is where the service settles payments.
	Facilitator       string `json:"facilitator,omitempty"`
	MaxTimeoutSeconds int    `json:"maxTimeoutSeconds,omitempty"`
}

// SettleResponse is the facilitator's answer, sent back in X-PAYMENT-RESPONSE.
type SettleResponse struct {
	Success bool `json:"success"`
	// Transaction is the transaction hash when settled.
	Transaction string `json:"transaction,omitempty"`
	Ledger      int64  `json:"ledger,omitempty"`
	Payer       string `json:"payer,omitempty"`
	// ErrorReason is a contract error name or another reason when not settled.
	ErrorReason string `json:"errorReason,omitempty"`
}

// PaymentPayload is what an agent sends in the X-PAYMENT header.
type PaymentPayload struct {
	X402Version int            `json:"x402Version"`
	Scheme      string         `json:"scheme"`
	Network     string         `json:"network"`
	Payload     paymentSigning `json:"payload"`
}

type paymentSigning struct {
	From          string `json:"from"`
	Authorization string `json:"authorization"`
}

// EncodeHeader encodes a value as a base64 JSON header.
func EncodeHeader(value any) (string, error) {
	data, err := json.Marshal(value)
	if err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(data), nil
}

// DecodeHeader decodes a base64 JSON header into out.
func DecodeHeader(header string, out any) error {
	data, err := base64.StdEncoding.DecodeString(header)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, out)
}

// signPayment builds the transfer, simulates it to get the authorization entry the
// wallet must sign, and signs it with the agent key. simulationSource is any
// funded account; it pays for nothing.
func signPayment(ctx context.Context, rpc *rpcClient, passphrase string, agent *Keypair, wallet string, req PaymentRequirements, simulationSource string) (*PaymentPayload, error) {
	amount, err := strconv.ParseInt(req.MaxAmountRequired, 10, 64)
	if err != nil || amount <= 0 {
		return nil, errors.New("the service asked for an invalid amount")
	}
	sequence, err := rpc.accountSequence(ctx, simulationSource)
	if err != nil {
		return nil, err
	}
	latest, err := rpc.latestLedger(ctx)
	if err != nil {
		return nil, err
	}
	tx, err := transferTransaction(simulationSource, sequence, req.Asset, wallet, req.PayTo, amount, uint64(nowUnix())+120)
	if err != nil {
		return nil, err
	}
	entries, err := rpc.simulate(ctx, tx)
	if err != nil {
		return nil, err
	}
	walletAddress, err := parseAddress(wallet)
	if err != nil {
		return nil, err
	}
	for _, encoded := range entries {
		entry, err := parseAuthEntry(encoded)
		if err != nil || entry.address != walletAddress {
			continue
		}
		signed, err := signAuthEntry(encoded, agent, uint32(latest+defaultValidForLedgers), passphrase)
		if err != nil {
			return nil, err
		}
		return &PaymentPayload{
			X402Version: x402Version,
			Scheme:      scheme,
			Network:     req.Network,
			Payload:     paymentSigning{From: wallet, Authorization: signed},
		}, nil
	}
	return nil, errors.New("the transfer did not ask the wallet for authorization")
}
