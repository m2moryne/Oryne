package oryne

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// contractErrors are the agent-wallet contract's errors, by number.
var contractErrors = map[int]string{
	1: "UnknownAgent", 2: "AgentPaused", 3: "AgentExpired", 4: "NotATransfer", 5: "WrongToken",
	6: "PayeeNotAllowed", 7: "OverPerTxLimit", 8: "OverBudget", 9: "InvalidAmount", 10: "AgentExists",
	11: "InvalidPolicy", 12: "NoPasskey", 13: "InvalidPasskeySignature", 14: "InvalidExpiry", 15: "AgentRemoved",
	16: "OverWalletCap", 17: "NoRecoveryAddress", 18: "NoPendingRecovery", 19: "RecoveryNotReady",
	20: "RecoveryExpired", 21: "InvalidOwner",
}

// tokenErrors are the Stellar Asset Contract's errors (the token, e.g. USDC) a payment can hit.
var tokenErrors = map[int]string{
	6: "AccountMissing", 8: "NegativeAmount", 10: "InsufficientBalance", 11: "BalanceDeauthorized",
	12: "Overflow", 13: "TrustlineMissing",
}

var (
	contractErrorPattern = regexp.MustCompile(`Error\(Contract, #(\d+)\)`)
	raisedByPattern      = regexp.MustCompile(`contract:(C[A-Z2-7]{55}), topics:\[error, Error\(Contract, #\d+\)\]`)
)

// ContractErrorName finds Error(Contract, #8) in a simulation or submission
// error and names it ("OverBudget"). The wallet and the token number their
// errors separately, so when the diagnostic log shows the error came from the
// contract transfer was called on, it is named from the token's errors.
func ContractErrorName(message string) (string, bool) {
	match := contractErrorPattern.FindStringSubmatch(message)
	if match == nil {
		return "", false
	}
	code, _ := strconv.Atoi(match[1])
	if raised := raisedByPattern.FindStringSubmatch(message); raised != nil &&
		strings.Contains(message, "topics:[fn_call, "+raised[1]+", transfer]") {
		if name, ok := tokenErrors[code]; ok {
			return name, true
		}
		return fmt.Sprintf("TokenError%d", code), true
	}
	if name, ok := contractErrors[code]; ok {
		return name, true
	}
	return fmt.Sprintf("ContractError%d", code), true
}

// StellarError is a failure from Stellar, with the contract error named when there is one.
type StellarError struct {
	Message       string
	Detail        string
	ContractError string
}

func (e *StellarError) Error() string {
	if e.ContractError != "" {
		return e.Message + ": " + e.ContractError
	}
	detail := e.Detail
	if len(detail) > 300 {
		detail = detail[:300]
	}
	return e.Message + ": " + detail
}

func newStellarError(message, detail string) *StellarError {
	name, _ := ContractErrorName(detail)
	return &StellarError{Message: message, Detail: detail, ContractError: name}
}

// APIError is an error answer from the Oryne API.
type APIError struct {
	Message string
	Status  int
}

func (e *APIError) Error() string { return e.Message }

// RefusalSource says who refused a payment.
type RefusalSource string

const (
	// RefusedByClient: this client declined to sign (a limit set in code, or a hook).
	RefusedByClient RefusalSource = "client"
	// RefusedByWallet: the wallet's contract, or the service, did not accept it.
	RefusedByWallet RefusalSource = "wallet"
)

// PaymentRefusedError means a payment was not made. Nothing moved.
type PaymentRefusedError struct {
	Reason       string
	Source       RefusalSource
	Requirements PaymentRequirements
}

func (e *PaymentRefusedError) Error() string { return e.Reason }
