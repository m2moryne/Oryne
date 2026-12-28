package oryne

import (
	"fmt"
	"strconv"
	"strings"
)

// Decimals is the precision of Stellar assets: 1 USDC is 10,000,000 base units.
const Decimals = 7

// ToBaseUnits converts a decimal string to base units: "0.008" becomes 80000.
// Amounts are strings on purpose, never floats: money should not depend on
// 0.1+0.2 not being 0.3. decimals defaults to 7.
func ToBaseUnits(amount string, decimals ...int) (int64, error) {
	places := Decimals
	if len(decimals) > 0 {
		places = decimals[0]
	}
	whole, fraction, hasDot := strings.Cut(amount, ".")
	if whole == "" || !digits(whole) || (hasDot && (fraction == "" || !digits(fraction))) {
		return 0, fmt.Errorf("invalid amount: %q", amount)
	}
	if len(fraction) > places {
		return 0, fmt.Errorf("too many decimals in %q", amount)
	}
	text := whole + fraction + strings.Repeat("0", places-len(fraction))
	units, err := strconv.ParseInt(text, 10, 64)
	if err != nil {
		return 0, fmt.Errorf("amount out of range: %q", amount)
	}
	return units, nil
}

// FromBaseUnits is the reverse: 80000 becomes "0.008".
func FromBaseUnits(units int64, decimals ...int) string {
	places := Decimals
	if len(decimals) > 0 {
		places = decimals[0]
	}
	sign := ""
	magnitude := uint64(units)
	if units < 0 {
		sign = "-"
		magnitude = uint64(-(units + 1)) + 1
	}
	text := strconv.FormatUint(magnitude, 10)
	if len(text) <= places {
		text = strings.Repeat("0", places-len(text)+1) + text
	}
	whole, fraction := text[:len(text)-places], strings.TrimRight(text[len(text)-places:], "0")
	if fraction == "" {
		return sign + whole
	}
	return sign + whole + "." + fraction
}

func digits(text string) bool {
	for _, r := range text {
		if r < '0' || r > '9' {
			return false
		}
	}
	return text != ""
}
