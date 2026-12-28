//! Soroban RPC (JSON-RPC over HTTP): just what paying needs.

use serde_json::{json, Value};

use crate::{xdr, Error};

pub(crate) struct Rpc {
    pub url: String,
    pub http: reqwest::Client,
}

impl Rpc {
    async fn call(&self, method: &str, params: Value) -> Result<Value, Error> {
        let body = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
        let response = self
            .http
            .post(&self.url)
            .json(&body)
            .send()
            .await
            .map_err(|e| Error::Http(format!("Stellar RPC unreachable: {e}")))?;
        let status = response.status();
        let parsed: Value = response
            .json()
            .await
            .map_err(|_| Error::Other(format!("Stellar RPC answered {status} with something that is not JSON")))?;
        if let Some(error) = parsed.get("error") {
            let message = error.get("message").and_then(Value::as_str).unwrap_or("error");
            return Err(Error::Other(format!("Stellar RPC: {message}")));
        }
        Ok(parsed.get("result").cloned().unwrap_or(Value::Null))
    }

    pub async fn latest_ledger(&self) -> Result<i64, Error> {
        let result = self.call("getLatestLedger", json!({})).await?;
        Ok(result.get("sequence").and_then(Value::as_i64).unwrap_or(0))
    }

    pub async fn account_sequence(&self, account: &str) -> Result<i64, Error> {
        let key = xdr::account_ledger_key(account)?;
        let result = self.call("getLedgerEntries", json!({ "keys": [key] })).await?;
        let entry = result
            .get("entries")
            .and_then(Value::as_array)
            .and_then(|entries| entries.first())
            .ok_or_else(|| Error::Other(format!("The simulation account {account} does not exist on this network")))?;
        xdr::account_sequence(entry.get("xdr").and_then(Value::as_str).unwrap_or_default())
    }

    /// The authorization entries the transaction needs signed.
    pub async fn simulate(&self, transaction: &str) -> Result<Vec<String>, Error> {
        let result = self.call("simulateTransaction", json!({ "transaction": transaction })).await?;
        if let Some(error) = result.get("error").and_then(Value::as_str).filter(|e| !e.is_empty()) {
            return Err(Error::stellar("Simulation failed", error));
        }
        Ok(result
            .get("results")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .flat_map(|item| item.get("auth").and_then(Value::as_array).into_iter().flatten())
            .filter_map(|auth| auth.as_str().map(str::to_string))
            .collect())
    }
}
