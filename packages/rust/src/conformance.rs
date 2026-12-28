//! Checks this crate against vectors made by the reference SDK (`packages/fixtures/conformance.json`).
//! Every Oryne SDK passes the same ones.

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde_json::Value;

use crate::agent::api_auth_header;
use crate::keys::{decode_strkey, encode_strkey, Address, Keypair, VERSION_CONTRACT};
use crate::xdr::{
    account_ledger_key, account_sequence, agent_signature_scval, parse_auth_entry, sign_auth_entry, transfer_transaction,
};
use crate::{
    complete_connection, connect_with_oryne, contract_error_name, decode_header, encode_header, from_base_units,
    is_address, parse_connect_callback, to_base_units, to_base_units_with, ConnectOptions, Error,
};

fn vectors() -> Value {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../fixtures/conformance.json");
    serde_json::from_str(&std::fs::read_to_string(path).expect("the shared fixtures")).expect("valid JSON")
}

fn text(v: &Value, key: &str) -> String {
    v[key].as_str().unwrap_or_else(|| panic!("{key} is a string")).to_string()
}

fn agent(v: &Value) -> Keypair {
    Keypair::from_secret(&text(v, "agentSecret")).unwrap()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(text: &str) -> Vec<u8> {
    (0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap()).collect()
}

#[test]
fn units() {
    let v = vectors();
    for pair in v["units"]["valid"].as_array().unwrap() {
        let (amount, units) = (pair[0].as_str().unwrap(), pair[1].as_str().unwrap());
        assert_eq!(to_base_units(amount).unwrap().to_string(), units, "{amount}");
    }
    for bad in v["units"]["invalid"].as_array().unwrap() {
        let bad = bad.as_str().unwrap();
        assert!(to_base_units(bad).is_err(), "\"{bad}\" should be refused");
    }
    for pair in v["units"]["format"].as_array().unwrap() {
        let units: i64 = pair[0].as_str().unwrap().parse().unwrap();
        assert_eq!(from_base_units(units), pair[1].as_str().unwrap());
    }
    for pair in v["units"]["decimals6"].as_array().unwrap() {
        let got = to_base_units_with(pair[0].as_str().unwrap(), 6).unwrap();
        assert_eq!(got.to_string(), pair[1].as_str().unwrap());
    }
    assert_eq!(from_base_units(-80000), "-0.008");
    assert_eq!(from_base_units(i64::MAX), "922337203685.4775807");
    assert_eq!(from_base_units(i64::MIN), "-922337203685.4775808");
    assert!(to_base_units("99999999999999999999").is_err());
}

#[test]
fn keys() {
    let v = vectors();
    let k = agent(&v);
    assert_eq!(k.public_key(), text(&v, "agentPublicKey"));
    assert_eq!(hex(&k.raw_public_key()), text(&v, "agentPublicKeyHex"));
    assert_eq!(k.secret(), text(&v, "agentSecret"));
    let wallet = Address::parse(&text(&v, "wallet")).unwrap();
    assert!(wallet.contract);
    assert_eq!(hex(&wallet.key), text(&v, "walletHex"));
    assert_eq!(wallet.to_string(), text(&v, "wallet"));
    let wallet_text = text(&v, "wallet");
    let flipped = format!("{}A", &wallet_text[..wallet_text.len() - 1]);
    for bad in ["", "G", flipped.as_str(), "not a key", text(&v, "agentSecret").as_str()] {
        assert!(!is_address(bad), "\"{bad}\" is not an address");
    }
    assert!(is_address(&text(&v, "payee")));
    assert!(Keypair::from_secret(&text(&v, "agentPublicKey")).is_err());
    assert_ne!(Keypair::random().unwrap().secret(), Keypair::random().unwrap().secret());
    assert!(!format!("{k:?}").contains(&text(&v, "agentSecret")), "a secret never lands in a log");
    assert_eq!(encode_strkey(VERSION_CONTRACT, &wallet.key), wallet_text);
    assert_eq!(decode_strkey(&wallet_text, VERSION_CONTRACT).unwrap(), wallet.key);
}

#[test]
fn contract_error_names() {
    for case in vectors()["contractErrors"].as_array().unwrap() {
        let message = case["message"].as_str().unwrap();
        assert_eq!(contract_error_name(message).as_deref(), case["name"].as_str(), "{message}");
    }
    let error = Error::stellar("Simulation failed", "HostError: Error(Contract, #8)");
    assert_eq!(error.to_string(), "Simulation failed: OverBudget");
}

#[test]
fn agent_signature() {
    let c = &vectors()["agentSignatureScval"];
    let xdr = agent_signature_scval(&unhex(c["publicKeyHex"].as_str().unwrap()), &unhex(c["signatureHex"].as_str().unwrap()));
    assert_eq!(B64.encode(xdr), c["xdr"].as_str().unwrap());
}

#[test]
fn transfer_transactions() {
    let v = vectors();
    for c in v["transferTx"].as_array().unwrap() {
        let got = transfer_transaction(
            &text(&v, "source"),
            c["sequence"].as_i64().unwrap(),
            &text(&v, "token"),
            &text(&v, "wallet"),
            &text(&v, "payee"),
            c["amount"].as_i64().unwrap(),
            c["maxTime"].as_i64().unwrap(),
        )
        .unwrap();
        assert_eq!(got, c["xdr"].as_str().unwrap(), "sequence {}", c["sequence"]);
    }
}

#[test]
fn signed_authorization_entries() {
    let v = vectors();
    let key = agent(&v);
    for c in v["signEntry"].as_array().unwrap() {
        let valid_until = c["validUntil"].as_u64().unwrap() as u32;
        let got = sign_auth_entry(c["unsigned"].as_str().unwrap(), &key, valid_until, &text(&v, "passphrase")).unwrap();
        assert_eq!(got, c["signed"].as_str().unwrap(), "{}", c["name"]);
        // A signed entry is not signed twice.
        assert!(sign_auth_entry(c["signed"].as_str().unwrap(), &key, valid_until, &text(&v, "passphrase")).is_err());
        assert!(parse_auth_entry(c["unsigned"].as_str().unwrap()).is_ok());
    }
    assert!(sign_auth_entry("not base64!", &key, 1, &text(&v, "passphrase")).is_err());
}

#[test]
fn account_entries() {
    let v = vectors();
    let entry = &v["accountEntry"];
    assert_eq!(account_sequence(entry["xdr"].as_str().unwrap()).unwrap(), entry["sequence"].as_i64().unwrap());
    assert!(account_sequence("AAAA").is_err());
    assert!(!account_ledger_key(&text(&v, "source")).unwrap().is_empty());
    assert!(account_ledger_key(&text(&v, "wallet")).is_err());
}

#[test]
fn api_auth_header_matches() {
    let v = vectors();
    let c = &v["apiAuth"];
    let got = api_auth_header(&agent(&v), c["method"].as_str().unwrap(), c["pathname"].as_str().unwrap(), c["timestamp"].as_i64().unwrap());
    assert_eq!(got, c["header"].as_str().unwrap());
}

#[test]
fn headers() {
    let h = &vectors()["headers"];
    let decoded: Value = decode_header(h["base64"].as_str().unwrap()).unwrap();
    assert_eq!(decoded, h["object"]);
    let again: Value = decode_header(&encode_header(&h["object"]).unwrap()).unwrap();
    assert_eq!(again, h["object"]);
    assert!(decode_header::<Value>("%%%").is_err());
}

#[test]
fn connect_url() {
    let v = vectors();
    let c = &v["connect"];
    let o = &c["options"];
    let connection = connect_with_oryne(ConnectOptions {
        client_id: text(o, "clientId"),
        redirect_uri: text(o, "redirectUri"),
        per_tx: text(o, "perTx"),
        budget: text(o, "budget"),
        window_days: o["windowDays"].as_f64(),
        payees: o["payees"].as_array().unwrap().iter().map(|p| p.as_str().unwrap().to_string()).collect(),
        expires_at: o["expiresAt"].as_u64(),
        name: Some(text(o, "name")),
        state: Some(text(o, "state")),
        secret: Some(text(c, "secret")),
        dashboard_url: Some(text(o, "dashboardUrl")),
    })
    .unwrap();
    let url = url::Url::parse(&connection.url).unwrap();
    assert_eq!(format!("{}://{}", url.scheme(), url.host_str().unwrap()), text(c, "origin"));
    assert_eq!(url.path(), text(c, "path"));
    let got: std::collections::BTreeMap<String, String> = url.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
    let want: std::collections::BTreeMap<String, String> =
        c["query"].as_object().unwrap().iter().map(|(k, v)| (k.clone(), v.as_str().unwrap().to_string())).collect();
    assert_eq!(got, want);
    assert_eq!(connection.public_key, text(c, "publicKey"));
    assert_eq!(connection.state, text(o, "state"));
    assert_eq!(connection.secret, text(c, "secret"));
}

#[test]
fn connect_validation() {
    let base = || ConnectOptions::new("app_1", "https://example.com/cb", "2", "50");
    let defaults = connect_with_oryne(base()).unwrap();
    assert_eq!(defaults.state.len(), 32);
    assert!(defaults.secret.starts_with('S'));
    assert_ne!(defaults.secret, connect_with_oryne(base()).unwrap().secret);
    let changes: Vec<Box<dyn Fn(&mut ConnectOptions)>> = vec![
        Box::new(|o| o.per_tx = "0".into()),
        Box::new(|o| o.per_tx = "60".into()),
        Box::new(|o| o.budget = "lots".into()),
        Box::new(|o| o.client_id = String::new()),
        Box::new(|o| o.redirect_uri = String::new()),
        Box::new(|o| o.window_days = Some(-1.0)),
    ];
    for change in changes {
        let mut options = base();
        change(&mut options);
        assert!(connect_with_oryne(options).is_err());
    }
}

#[test]
fn connect_callbacks() {
    let v = vectors();
    for cb in v["connect"]["callbacks"].as_array().unwrap() {
        let (url, state) = (cb["url"].as_str().unwrap(), cb["state"].as_str().unwrap());
        let got = parse_connect_callback(url, state);
        if let Some(result) = cb.get("result").filter(|r| !r.is_null()) {
            let got = got.unwrap_or_else(|e| panic!("{url}: {e}"));
            assert_eq!(got.wallet, result["wallet"].as_str().unwrap());
            assert_eq!(got.agent, result["agent"].as_str().unwrap());
            assert_eq!(got.tx.as_deref(), result["tx"].as_str());
        } else if cb["error"] == "state_mismatch" {
            assert!(matches!(got, Err(Error::StateMismatch)), "{url}");
        } else {
            match got {
                Err(Error::Connect { code }) => assert_eq!(code, cb["error"].as_str().unwrap()),
                other => panic!("{url}: {other:?}"),
            }
        }
    }
    let first = v["connect"]["callbacks"][0]["url"].as_str().unwrap();
    assert!(matches!(parse_connect_callback(first, ""), Err(Error::StateMismatch)));
}

#[test]
fn complete_connection_checks_the_key() {
    let v = vectors();
    let c = &v["connect"];
    let cb = &c["callbacks"][0];
    let connected = complete_connection(cb["url"].as_str().unwrap(), cb["state"].as_str().unwrap(), &text(c, "secret"), Some("https://api.example.test")).unwrap();
    assert_eq!(connected.wallet, text(&v, "wallet"));
    assert_eq!(connected.agent.public_key(), text(&v, "agentPublicKey"));
    let other = Keypair::random().unwrap().secret();
    assert!(complete_connection(cb["url"].as_str().unwrap(), cb["state"].as_str().unwrap(), &other, None).is_err());
}
