package oryne

import (
	"fmt"
	"net/url"
	"strings"
)

// PayeeRule says who the agent may pay. The wallet contract is the hard limit
// and refuses anything outside the mandate; these checks sit in front of it and
// decide whether the agent should agree to a 402 at all.
//
// The zero value allows any payee. Use DirectoryPayees or OnlyPayees to narrow it.
type PayeeRule struct {
	directory bool
	addresses []string
}

// DirectoryPayees allows only services listed in the Oryne directory, and only
// at the address their listing gives for that host.
func DirectoryPayees() PayeeRule { return PayeeRule{directory: true} }

// OnlyPayees allows only these Stellar addresses.
func OnlyPayees(addresses ...string) PayeeRule {
	return PayeeRule{addresses: append([]string(nil), addresses...)}
}

// PaymentCheck is a payment the agent is about to sign.
type PaymentCheck struct {
	// URL is the address that answered 402, after any redirects.
	URL          string
	Requirements PaymentRequirements
	// Amount is in token units, e.g. "0.05".
	Amount string
}

// BeforePay has the last say before signing. Return nil to pay, or an error whose
// message becomes the reason for refusing.
type BeforePay func(PaymentCheck) error

type listing struct {
	URL   string `json:"url"`
	PayTo string `json:"payTo"`
}

func short(address string) string {
	if len(address) <= 8 {
		return address
	}
	return address[:4] + "…" + address[len(address)-4:]
}

// originOf turns https://api.example.com:8443/x?y into https://api.example.com:8443.
func originOf(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme == "" || u.Hostname() == "" {
		return ""
	}
	host := u.Hostname()
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	port := u.Port()
	if port != "" && !((u.Scheme == "https" && port == "443") || (u.Scheme == "http" && port == "80")) {
		host += ":" + port
	}
	return u.Scheme + "://" + host
}

// refusal is why the agent should not pay payTo for target under the rule, or "" if it may.
func (r PayeeRule) refusal(target, payTo string, directory func(origin string) ([]listing, error)) string {
	if r.directory {
		origin := originOf(target)
		if origin == "" {
			return fmt.Sprintf("Can't tell which service %s is", target)
		}
		all, err := directory(origin)
		if err != nil {
			return fmt.Sprintf("Could not check the Oryne directory: %v", err)
		}
		host := strings.SplitN(origin, "://", 2)[1]
		var listed []string
		for _, l := range all {
			if originOf(l.URL) != origin {
				continue
			}
			if l.PayTo == payTo {
				return ""
			}
			listed = append(listed, short(l.PayTo))
		}
		if len(listed) == 0 {
			return fmt.Sprintf("%s is not listed in the Oryne directory", host)
		}
		return fmt.Sprintf("%s asks to be paid at %s, but its directory listing pays %s", host, short(payTo), strings.Join(listed, ", "))
	}
	if len(r.addresses) == 0 {
		return ""
	}
	for _, address := range r.addresses {
		if address == payTo {
			return ""
		}
	}
	return fmt.Sprintf("Payee %s is not in this agent's allowed payees", short(payTo))
}
