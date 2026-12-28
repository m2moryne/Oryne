package oryne_test

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"

	oryne "github.com/m2moryne/Oryne/packages/go"
)

func ExampleAgent_Get() {
	agent, err := oryne.NewAgent(oryne.Options{Secret: os.Getenv("ORYNE_AGENT_SECRET")})
	if err != nil {
		fmt.Println(err)
		return
	}
	res, err := agent.Get(context.Background(), "https://demo.oryne.org/quote")
	var refused *oryne.PaymentRefusedError
	if errors.As(err, &refused) {
		fmt.Println("not paid:", refused.Reason)
		return
	}
	if err != nil {
		fmt.Println(err)
		return
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(res.Body)
	fmt.Println(string(body))
}

func ExampleToBaseUnits() {
	units, _ := oryne.ToBaseUnits("0.008")
	fmt.Println(units, oryne.FromBaseUnits(units))
	// Output: 80000 0.008
}
