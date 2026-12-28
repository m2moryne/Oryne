//! Stellar's string keys (`G...`, `S...`, `C...`) and ed25519 signing.

use ed25519_dalek::{Signer, SigningKey};

use crate::Error;

pub(crate) const VERSION_ACCOUNT: u8 = 6 << 3; // G...
pub(crate) const VERSION_SEED: u8 = 18 << 3; // S...
pub(crate) const VERSION_CONTRACT: u8 = 2 << 3; // C...

const ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

fn crc16(data: &[u8]) -> u16 {
    let mut crc: u16 = 0;
    for &byte in data {
        crc ^= u16::from(byte) << 8;
        for _ in 0..8 {
            crc = if crc & 0x8000 != 0 { (crc << 1) ^ 0x1021 } else { crc << 1 };
        }
    }
    crc
}

fn base32_encode(data: &[u8]) -> String {
    let mut out = String::new();
    let (mut buffer, mut bits) = (0u32, 0u32);
    for &byte in data {
        buffer = (buffer << 8) | u32::from(byte);
        bits += 8;
        while bits >= 5 {
            out.push(ALPHABET[((buffer >> (bits - 5)) & 31) as usize] as char);
            bits -= 5;
        }
        buffer &= (1 << bits) - 1;
    }
    if bits > 0 {
        out.push(ALPHABET[((buffer << (5 - bits)) & 31) as usize] as char);
    }
    out
}

fn base32_decode(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let (mut buffer, mut bits) = (0u32, 0u32);
    for c in text.bytes() {
        let value = ALPHABET.iter().position(|&a| a == c)? as u32;
        buffer = (buffer << 5) | value;
        bits += 5;
        if bits >= 8 {
            out.push((buffer >> (bits - 8)) as u8);
            bits -= 8;
            buffer &= (1 << bits) - 1;
        }
    }
    Some(out)
}

pub(crate) fn encode_strkey(version: u8, payload: &[u8]) -> String {
    let mut raw = vec![version];
    raw.extend_from_slice(payload);
    let sum = crc16(&raw);
    raw.push(sum as u8); // little endian checksum
    raw.push((sum >> 8) as u8);
    base32_encode(&raw)
}

fn abbreviate(text: &str) -> String {
    if text.chars().count() > 12 {
        format!("{}…", text.chars().take(6).collect::<String>())
    } else {
        text.to_string()
    }
}

pub(crate) fn decode_strkey(text: &str, version: u8) -> Result<[u8; 32], Error> {
    let bad = || Error::Invalid(format!("Not a valid Stellar key: \"{}\"", abbreviate(text)));
    let raw = base32_decode(text).ok_or_else(bad)?;
    if raw.len() != 35 || raw[0] != version {
        return Err(bad());
    }
    let sum = crc16(&raw[..33]);
    if raw[33] != sum as u8 || raw[34] != (sum >> 8) as u8 {
        return Err(Error::Invalid(format!("Not a valid Stellar key (bad checksum): \"{}\"", abbreviate(text))));
    }
    let mut key = [0u8; 32];
    key.copy_from_slice(&raw[1..33]);
    Ok(key)
}

/// A Stellar account (`G...`) or contract (`C...`) as raw bytes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Address {
    pub contract: bool,
    pub key: [u8; 32],
}

impl Address {
    pub fn parse(text: &str) -> Result<Self, Error> {
        if text.starts_with('C') {
            Ok(Self { contract: true, key: decode_strkey(text, VERSION_CONTRACT)? })
        } else {
            Ok(Self { contract: false, key: decode_strkey(text, VERSION_ACCOUNT)? })
        }
    }
}

impl std::fmt::Display for Address {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&encode_strkey(if self.contract { VERSION_CONTRACT } else { VERSION_ACCOUNT }, &self.key))
    }
}

/// Whether `text` is a Stellar account (`G...`) or contract (`C...`) address.
pub fn is_address(text: &str) -> bool {
    Address::parse(text).is_ok()
}

/// An ed25519 signing key in Stellar's format.
#[derive(Clone)]
pub struct Keypair {
    signing: SigningKey,
}

impl Keypair {
    /// Reads a secret key (`S...`).
    pub fn from_secret(secret: &str) -> Result<Self, Error> {
        let seed = decode_strkey(secret, VERSION_SEED)
            .map_err(|_| Error::Invalid("Not a valid Stellar secret key (S...)".into()))?;
        Ok(Self { signing: SigningKey::from_bytes(&seed) })
    }

    /// Makes a new key.
    pub fn random() -> Result<Self, Error> {
        let mut seed = [0u8; 32];
        getrandom::getrandom(&mut seed).map_err(|e| Error::Invalid(format!("No randomness available: {e}")))?;
        Ok(Self { signing: SigningKey::from_bytes(&seed) })
    }

    /// The `G...` address.
    pub fn public_key(&self) -> String {
        encode_strkey(VERSION_ACCOUNT, &self.raw_public_key())
    }

    /// The `S...` secret key. Keep it out of logs.
    pub fn secret(&self) -> String {
        encode_strkey(VERSION_SEED, &self.signing.to_bytes())
    }

    pub(crate) fn raw_public_key(&self) -> [u8; 32] {
        self.signing.verifying_key().to_bytes()
    }

    pub(crate) fn sign(&self, message: &[u8]) -> [u8; 64] {
        self.signing.sign(message).to_bytes()
    }
}

impl std::fmt::Debug for Keypair {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Keypair({})", self.public_key()) // never the secret
    }
}
