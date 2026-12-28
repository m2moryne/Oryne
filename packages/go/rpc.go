package oryne

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"time"
)

func nowUnix() int64 { return time.Now().Unix() }

// rpcClient speaks Soroban RPC (JSON-RPC over HTTP): just what paying needs.
type rpcClient struct {
	url  string
	http *http.Client
}

type rpcResponse struct {
	Result json.RawMessage `json:"result"`
	Error  *struct {
		Message string `json:"message"`
	} `json:"error"`
}

func (c *rpcClient) call(ctx context.Context, method string, params any, out any) error {
	body, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.url, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("content-type", "application/json")
	res, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("stellar RPC unreachable: %w", err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	if err != nil {
		return err
	}
	var parsed rpcResponse
	if err := json.Unmarshal(data, &parsed); err != nil {
		return fmt.Errorf("stellar RPC answered %d with something that is not JSON", res.StatusCode)
	}
	if parsed.Error != nil {
		return fmt.Errorf("stellar RPC: %s", parsed.Error.Message)
	}
	return json.Unmarshal(parsed.Result, out)
}

func (c *rpcClient) latestLedger(ctx context.Context) (int64, error) {
	var result struct {
		Sequence int64 `json:"sequence"`
	}
	if err := c.call(ctx, "getLatestLedger", struct{}{}, &result); err != nil {
		return 0, err
	}
	return result.Sequence, nil
}

func (c *rpcClient) accountSequence(ctx context.Context, account string) (int64, error) {
	key, err := accountLedgerKey(account)
	if err != nil {
		return 0, err
	}
	var result struct {
		Entries []struct {
			XDR string `json:"xdr"`
		} `json:"entries"`
	}
	if err := c.call(ctx, "getLedgerEntries", map[string]any{"keys": []string{key}}, &result); err != nil {
		return 0, err
	}
	if len(result.Entries) == 0 {
		return 0, fmt.Errorf("the simulation account %s does not exist on this network", account)
	}
	return accountSequence(result.Entries[0].XDR)
}

// simulate returns the authorization entries the transaction needs signed.
func (c *rpcClient) simulate(ctx context.Context, transaction string) ([]string, error) {
	var result struct {
		Error   string `json:"error"`
		Results []struct {
			Auth []string `json:"auth"`
		} `json:"results"`
	}
	if err := c.call(ctx, "simulateTransaction", map[string]any{"transaction": transaction}, &result); err != nil {
		return nil, err
	}
	if result.Error != "" {
		return nil, newStellarError("Simulation failed", result.Error)
	}
	var entries []string
	for _, r := range result.Results {
		entries = append(entries, r.Auth...)
	}
	return entries, nil
}
