package oryne

import (
	"fmt"
	"strconv"
)

func itoa(v int64) string { return strconv.FormatInt(v, 10) }

func fmtSscan(text string, out *int64) (int, error) { return fmt.Sscan(text, out) }
