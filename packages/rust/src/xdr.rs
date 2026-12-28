//! The slice of Stellar XDR that paying needs, written by hand so the crate depends on no Stellar
//! SDK and no SDK version. Every function here is checked byte for byte against test vectors made
//! by the reference SDK (`packages/fixtures`).

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use sha2::{Digest, Sha256};

use crate::keys::{Address, Keypair};
use crate::Error;

const SCV_VOID: u32 = 1;
const SCV_I128: u32 = 10;
const SCV_BYTES: u32 = 13;
const SCV_SYMBOL: u32 = 15;
const SCV_VEC: u32 = 16;
const SCV_MAP: u32 = 17;
const SCV_ADDRESS: u32 = 18;

const CRED_ADDRESS: u32 = 1;
const CRED_ADDRESS_V2: u32 = 2;

const ENVELOPE_AUTH: u32 = 9; // ENVELOPE_TYPE_SOROBAN_AUTHORIZATION
const ENVELOPE_AUTH_WITH_ADDRESS: u32 = 10; // ENVELOPE_TYPE_SOROBAN_AUTHORIZATION_WITH_ADDRESS

/// Big-endian writer.
#[derive(Default)]
struct Writer(Vec<u8>);

impl Writer {
    fn u32(&mut self, v: u32) -> &mut Self {
        self.0.extend_from_slice(&v.to_be_bytes());
        self
    }
    fn i64(&mut self, v: i64) -> &mut Self {
        self.0.extend_from_slice(&v.to_be_bytes());
        self
    }
    fn raw(&mut self, bytes: &[u8]) -> &mut Self {
        self.0.extend_from_slice(bytes);
        self
    }
    /// A length, the bytes, and zero padding up to a multiple of four.
    fn var_opaque(&mut self, bytes: &[u8]) -> &mut Self {
        self.u32(bytes.len() as u32).raw(bytes);
        for _ in 0..(4 - bytes.len() % 4) % 4 {
            self.0.push(0);
        }
        self
    }
    fn sc_address(&mut self, a: &Address) -> &mut Self {
        if a.contract {
            self.u32(1);
        } else {
            self.u32(0).u32(0); // SC_ADDRESS_TYPE_ACCOUNT, PUBLIC_KEY_TYPE_ED25519
        }
        self.raw(&a.key)
    }
    fn scv_address(&mut self, a: &Address) -> &mut Self {
        self.u32(SCV_ADDRESS).sc_address(a)
    }
    fn scv_symbol(&mut self, s: &str) -> &mut Self {
        self.u32(SCV_SYMBOL).var_opaque(s.as_bytes())
    }
    fn scv_bytes(&mut self, b: &[u8]) -> &mut Self {
        self.u32(SCV_BYTES).var_opaque(b)
    }
}

/// `Signature::Agent`: a contract enum variant with one value is `vec[symbol, value]`, and a
/// struct is a map with symbol keys.
pub(crate) fn agent_signature_scval(public_key: &[u8], signature: &[u8]) -> Vec<u8> {
    let mut w = Writer::default();
    w.u32(SCV_VEC).u32(1).u32(2); // present, two elements
    w.scv_symbol("Agent");
    w.u32(SCV_MAP).u32(1).u32(2); // present, two entries
    w.scv_symbol("public_key").scv_bytes(public_key);
    w.scv_symbol("signature").scv_bytes(signature);
    w.0
}

/// An unsigned transaction that calls `token.transfer(from, to, amount)`, base64 encoded, for
/// simulation. `sequence` is the source account's current sequence number.
pub(crate) fn transfer_transaction(
    source: &str,
    sequence: i64,
    token: &str,
    from: &str,
    to: &str,
    amount: i64,
    max_time: i64,
) -> Result<String, Error> {
    let src = Address::parse(source)?;
    if src.contract {
        return Err(Error::Invalid("Simulation source must be a Stellar account (G...)".into()));
    }
    let mut w = Writer::default();
    w.u32(2); // ENVELOPE_TYPE_TX
    w.u32(0).raw(&src.key); // KEY_TYPE_ED25519, the source account
    w.u32(100); // fee: one operation at the base fee
    w.i64(sequence + 1); // the next sequence number
    w.u32(1).i64(0).i64(max_time); // PRECOND_TIME: minTime, maxTime
    w.u32(0); // MEMO_NONE
    w.u32(1); // one operation
    w.u32(0); // no operation source
    w.u32(24); // INVOKE_HOST_FUNCTION
    w.u32(0); // HOST_FUNCTION_TYPE_INVOKE_CONTRACT
    w.sc_address(&Address::parse(token)?);
    w.var_opaque(b"transfer");
    w.u32(3); // arguments
    w.scv_address(&Address::parse(from)?);
    w.scv_address(&Address::parse(to)?);
    w.u32(SCV_I128).i64(if amount < 0 { -1 } else { 0 }).i64(amount);
    w.u32(0); // no authorization entries yet
    w.u32(0); // transaction ext
    w.u32(0); // no signatures
    Ok(B64.encode(&w.0))
}

/// The key to look an account up in `getLedgerEntries`.
pub(crate) fn account_ledger_key(account: &str) -> Result<String, Error> {
    let a = Address::parse(account)?;
    if a.contract {
        return Err(Error::Invalid("Not a Stellar account (G...)".into()));
    }
    let mut w = Writer::default();
    w.u32(0).u32(0).raw(&a.key); // LEDGER_ENTRY_TYPE_ACCOUNT, ed25519
    Ok(B64.encode(&w.0))
}

/// Reads the sequence number out of an account's ledger entry data.
pub(crate) fn account_sequence(entry_xdr: &str) -> Result<i64, Error> {
    let bad = || Error::Invalid("Unexpected account entry from the RPC".into());
    let raw = B64.decode(entry_xdr).map_err(|_| bad())?;
    if raw.len() < 56 || raw[0..4] != [0, 0, 0, 0] {
        return Err(bad());
    }
    // type(4) + accountID(36) + balance(8), then seqNum(8).
    Ok(i64::from_be_bytes(raw[48..56].try_into().map_err(|_| bad())?))
}

/// The part of a Soroban authorization entry that signing touches.
pub(crate) struct AuthEntry {
    pub kind: u32,
    pub address: Address,
    pub nonce: i64,
    /// The invocation tree, kept exactly as received.
    pub rest: Vec<u8>,
}

struct Reader<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], Error> {
        if self.pos + n > self.bytes.len() {
            return Err(Error::Invalid("Authorization entry is truncated".into()));
        }
        let out = &self.bytes[self.pos..self.pos + n];
        self.pos += n;
        Ok(out)
    }
    fn u32(&mut self) -> Result<u32, Error> {
        Ok(u32::from_be_bytes(self.take(4)?.try_into().expect("four bytes")))
    }
}

pub(crate) fn parse_auth_entry(encoded: &str) -> Result<AuthEntry, Error> {
    let raw = B64
        .decode(encoded)
        .map_err(|_| Error::Invalid("Authorization entry is not base64".into()))?;
    let mut r = Reader { bytes: &raw, pos: 0 };
    let kind = r.u32()?;
    if kind != CRED_ADDRESS && kind != CRED_ADDRESS_V2 {
        return Err(Error::Invalid(format!("Unsupported authorization credentials type {kind}")));
    }
    let contract = match r.u32()? {
        0 => {
            r.u32()?; // PUBLIC_KEY_TYPE_ED25519
            false
        }
        1 => true,
        other => return Err(Error::Invalid(format!("Unsupported address type {other}"))),
    };
    let mut key = [0u8; 32];
    key.copy_from_slice(r.take(32)?);
    let nonce = i64::from_be_bytes(r.take(8)?.try_into().expect("eight bytes"));
    r.u32()?; // signatureExpirationLedger, replaced when signing
    if r.u32()? != SCV_VOID {
        return Err(Error::Invalid("Authorization entry is already signed".into()));
    }
    Ok(AuthEntry { kind, address: Address { contract, key }, nonce, rest: raw[r.pos..].to_vec() })
}

/// Signs a simulated authorization entry as the agent: sets the expiry ledger, hashes the entry's
/// preimage for the network, signs the hash and writes the agent signature in, leaving the
/// invocation untouched.
pub(crate) fn sign_auth_entry(
    encoded: &str,
    agent: &Keypair,
    valid_until: u32,
    passphrase: &str,
) -> Result<String, Error> {
    let entry = parse_auth_entry(encoded)?;
    let network_id = Sha256::digest(passphrase.as_bytes());

    let mut pre = Writer::default();
    if entry.kind == CRED_ADDRESS {
        pre.u32(ENVELOPE_AUTH).raw(&network_id).i64(entry.nonce).u32(valid_until);
    } else {
        pre.u32(ENVELOPE_AUTH_WITH_ADDRESS)
            .raw(&network_id)
            .i64(entry.nonce)
            .u32(valid_until)
            .sc_address(&entry.address);
    }
    pre.raw(&entry.rest);
    let payload = Sha256::digest(&pre.0);
    let signature = agent_signature_scval(&agent.raw_public_key(), &agent.sign(&payload));

    let mut out = Writer::default();
    out.u32(entry.kind).sc_address(&entry.address).i64(entry.nonce).u32(valid_until);
    out.raw(&signature).raw(&entry.rest);
    Ok(B64.encode(&out.0))
}
