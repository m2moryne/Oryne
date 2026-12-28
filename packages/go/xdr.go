package oryne

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
)

// The slice of Stellar XDR that paying needs, written by hand so the package
// depends on no Stellar SDK and no SDK version. Every function here is checked
// byte for byte against test vectors made by the reference SDK
// (packages/fixtures).

const (
	scvVoid    = 1
	scvI128    = 10
	scvBytes   = 13
	scvSymbol  = 15
	scvVec     = 16
	scvMap     = 17
	scvAddress = 18

	credAddress   = 1
	credAddressV2 = 2

	envelopeAuth            = 9  // ENVELOPE_TYPE_SOROBAN_AUTHORIZATION
	envelopeAuthWithAddress = 10 // ENVELOPE_TYPE_SOROBAN_AUTHORIZATION_WITH_ADDRESS
)

type xdrWriter struct{ b []byte }

func (w *xdrWriter) u32(v uint32) { w.b = binary.BigEndian.AppendUint32(w.b, v) }
func (w *xdrWriter) i32(v int32)  { w.u32(uint32(v)) }
func (w *xdrWriter) u64(v uint64) { w.b = binary.BigEndian.AppendUint64(w.b, v) }
func (w *xdrWriter) i64(v int64)  { w.u64(uint64(v)) }
func (w *xdrWriter) raw(p []byte) { w.b = append(w.b, p...) }
func (w *xdrWriter) boolean(v bool) {
	if v {
		w.u32(1)
	} else {
		w.u32(0)
	}
}

// varOpaque writes a length, the bytes, and zero padding up to a multiple of four.
func (w *xdrWriter) varOpaque(p []byte) {
	w.u32(uint32(len(p)))
	w.raw(p)
	for i := len(p); i%4 != 0; i++ {
		w.b = append(w.b, 0)
	}
}

func (w *xdrWriter) scAddress(a address) {
	if a.contract {
		w.i32(1)
	} else {
		w.i32(0) // SC_ADDRESS_TYPE_ACCOUNT
		w.i32(0) // PUBLIC_KEY_TYPE_ED25519
	}
	w.raw(a.key[:])
}

func (w *xdrWriter) scvAddress(a address) { w.i32(scvAddress); w.scAddress(a) }
func (w *xdrWriter) scvSymbol(s string)   { w.i32(scvSymbol); w.varOpaque([]byte(s)) }
func (w *xdrWriter) scvBytes(p []byte)    { w.i32(scvBytes); w.varOpaque(p) }
func (w *xdrWriter) scvVoid()             { w.i32(scvVoid) }
func (w *xdrWriter) scvI128(v int64) {
	w.i32(scvI128)
	if v < 0 {
		w.i64(-1)
	} else {
		w.i64(0)
	}
	w.u64(uint64(v))
}

// agentSignatureScVal is Signature::Agent: a contract enum variant with one
// value is vec[symbol, value], and a struct is a map with symbol keys.
func agentSignatureScVal(publicKey, signature []byte) []byte {
	w := &xdrWriter{}
	w.i32(scvVec)
	w.u32(1) // present
	w.u32(2) // two elements
	w.scvSymbol("Agent")
	w.i32(scvMap)
	w.u32(1) // present
	w.u32(2) // two entries
	w.scvSymbol("public_key")
	w.scvBytes(publicKey)
	w.scvSymbol("signature")
	w.scvBytes(signature)
	return w.b
}

// transferTransaction is an unsigned transaction that calls token.transfer(from, to, amount),
// base64 encoded, for simulation. sequence is the source account's current sequence number.
func transferTransaction(source string, sequence int64, token, from, to string, amount int64, maxTime uint64) (string, error) {
	src, err := parseAddress(source)
	if err != nil || src.contract {
		return "", errors.New("simulation source must be a Stellar account (G...)")
	}
	asset, err := parseAddress(token)
	if err != nil {
		return "", err
	}
	fromAddr, err := parseAddress(from)
	if err != nil {
		return "", err
	}
	toAddr, err := parseAddress(to)
	if err != nil {
		return "", err
	}
	w := &xdrWriter{}
	w.i32(2) // ENVELOPE_TYPE_TX
	w.i32(0) // KEY_TYPE_ED25519 (the source account)
	w.raw(src.key[:])
	w.u32(100)          // fee: one operation at the base fee
	w.i64(sequence + 1) // the next sequence number
	w.i32(1)            // PRECOND_TIME
	w.u64(0)            // minTime
	w.u64(maxTime)      // maxTime
	w.i32(0)            // MEMO_NONE
	w.u32(1)            // one operation
	w.boolean(false)    // no operation source
	w.i32(24)           // INVOKE_HOST_FUNCTION
	w.i32(0)            // HOST_FUNCTION_TYPE_INVOKE_CONTRACT
	w.scAddress(asset)
	w.varOpaque([]byte("transfer"))
	w.u32(3) // arguments
	w.scvAddress(fromAddr)
	w.scvAddress(toAddr)
	w.scvI128(amount)
	w.u32(0) // no authorization entries yet
	w.i32(0) // transaction ext
	w.u32(0) // no signatures
	return base64.StdEncoding.EncodeToString(w.b), nil
}

// accountLedgerKey is the key to look an account up in getLedgerEntries.
func accountLedgerKey(account string) (string, error) {
	a, err := parseAddress(account)
	if err != nil || a.contract {
		return "", errors.New("not a Stellar account (G...)")
	}
	w := &xdrWriter{}
	w.i32(0) // LEDGER_ENTRY_TYPE_ACCOUNT
	w.i32(0) // PUBLIC_KEY_TYPE_ED25519
	w.raw(a.key[:])
	return base64.StdEncoding.EncodeToString(w.b), nil
}

// accountSequence reads the sequence number out of an account's ledger entry data.
func accountSequence(entryXDR string) (int64, error) {
	raw, err := base64.StdEncoding.DecodeString(entryXDR)
	if err != nil || len(raw) < 56 || binary.BigEndian.Uint32(raw[0:4]) != 0 {
		return 0, errors.New("unexpected account entry from the RPC")
	}
	// type(4) + accountID(36) + balance(8), then seqNum(8).
	return int64(binary.BigEndian.Uint64(raw[48:56])), nil
}

// authEntry is the part of a Soroban authorization entry that signing touches.
type authEntry struct {
	kind    uint32
	address address
	nonce   int64
	rest    []byte // the invocation tree, kept exactly as received
}

type xdrReader struct {
	b   []byte
	pos int
}

var errShort = errors.New("authorization entry is truncated")

func (r *xdrReader) take(n int) ([]byte, error) {
	if r.pos+n > len(r.b) {
		return nil, errShort
	}
	out := r.b[r.pos : r.pos+n]
	r.pos += n
	return out, nil
}

func (r *xdrReader) u32() (uint32, error) {
	p, err := r.take(4)
	if err != nil {
		return 0, err
	}
	return binary.BigEndian.Uint32(p), nil
}

func (r *xdrReader) u64() (uint64, error) {
	p, err := r.take(8)
	if err != nil {
		return 0, err
	}
	return binary.BigEndian.Uint64(p), nil
}

func parseAuthEntry(encoded string) (*authEntry, error) {
	raw, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return nil, fmt.Errorf("authorization entry is not base64: %w", err)
	}
	r := &xdrReader{b: raw}
	kind, err := r.u32()
	if err != nil {
		return nil, err
	}
	if kind != credAddress && kind != credAddressV2 {
		return nil, fmt.Errorf("unsupported authorization credentials type %d", kind)
	}
	entry := &authEntry{kind: kind}
	scType, err := r.u32()
	if err != nil {
		return nil, err
	}
	switch scType {
	case 0:
		if _, err = r.u32(); err != nil { // PUBLIC_KEY_TYPE_ED25519
			return nil, err
		}
	case 1:
		entry.address.contract = true
	default:
		return nil, fmt.Errorf("unsupported address type %d", scType)
	}
	key, err := r.take(32)
	if err != nil {
		return nil, err
	}
	copy(entry.address.key[:], key)
	nonce, err := r.u64()
	if err != nil {
		return nil, err
	}
	entry.nonce = int64(nonce)
	if _, err = r.u32(); err != nil { // signatureExpirationLedger, replaced when signing
		return nil, err
	}
	void, err := r.u32()
	if err != nil {
		return nil, err
	}
	if void != scvVoid {
		return nil, errors.New("authorization entry is already signed")
	}
	entry.rest = raw[r.pos:]
	return entry, nil
}

func (e *authEntry) writeAddress(w *xdrWriter) { w.scAddress(e.address) }

// signAuthEntry signs a simulated authorization entry as the agent. It sets the
// expiry ledger, hashes the entry's preimage for the network, signs the hash and
// writes the agent signature in, leaving the invocation untouched.
func signAuthEntry(encoded string, agent *Keypair, validUntil uint32, passphrase string) (string, error) {
	entry, err := parseAuthEntry(encoded)
	if err != nil {
		return "", err
	}
	networkID := sha256.Sum256([]byte(passphrase))

	pre := &xdrWriter{}
	if entry.kind == credAddress {
		pre.i32(envelopeAuth)
		pre.raw(networkID[:])
		pre.i64(entry.nonce)
		pre.u32(validUntil)
	} else {
		pre.i32(envelopeAuthWithAddress)
		pre.raw(networkID[:])
		pre.i64(entry.nonce)
		pre.u32(validUntil)
		entry.writeAddress(pre)
	}
	pre.raw(entry.rest)
	payload := sha256.Sum256(pre.b)
	signature := agentSignatureScVal(agent.raw(), agent.sign(payload[:]))

	out := &xdrWriter{}
	out.u32(entry.kind)
	entry.writeAddress(out)
	out.i64(entry.nonce)
	out.u32(validUntil)
	out.raw(signature)
	out.raw(entry.rest)
	return base64.StdEncoding.EncodeToString(out.b), nil
}
