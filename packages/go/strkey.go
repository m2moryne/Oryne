package oryne

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base32"
	"errors"
	"fmt"
)

// Stellar's string keys: a version byte, the payload and a CRC16 checksum, in base32.
const (
	versionAccount  byte = 6 << 3  // G...
	versionSeed     byte = 18 << 3 // S...
	versionContract byte = 2 << 3  // C...
)

var base32NoPad = base32.StdEncoding.WithPadding(base32.NoPadding)

func crc16(data []byte) uint16 {
	var crc uint16
	for _, b := range data {
		crc ^= uint16(b) << 8
		for i := 0; i < 8; i++ {
			if crc&0x8000 != 0 {
				crc = crc<<1 ^ 0x1021
			} else {
				crc <<= 1
			}
		}
	}
	return crc
}

func encodeStrkey(version byte, payload []byte) string {
	raw := append([]byte{version}, payload...)
	sum := crc16(raw)
	raw = append(raw, byte(sum), byte(sum>>8)) // little endian
	return base32NoPad.EncodeToString(raw)
}

func decodeStrkey(text string, version byte) ([]byte, error) {
	raw, err := base32NoPad.DecodeString(text)
	if err != nil || len(raw) != 35 || raw[0] != version {
		return nil, fmt.Errorf("not a valid Stellar key: %q", abbreviate(text))
	}
	sum := crc16(raw[:33])
	if raw[33] != byte(sum) || raw[34] != byte(sum>>8) {
		return nil, fmt.Errorf("not a valid Stellar key (bad checksum): %q", abbreviate(text))
	}
	return raw[1:33], nil
}

func abbreviate(text string) string {
	if len(text) > 12 {
		return text[:6] + "…"
	}
	return text
}

// address is a Stellar account (G...) or contract (C...) as raw bytes.
type address struct {
	contract bool
	key      [32]byte
}

func parseAddress(text string) (address, error) {
	if len(text) > 0 && text[0] == 'C' {
		key, err := decodeStrkey(text, versionContract)
		if err != nil {
			return address{}, err
		}
		a := address{contract: true}
		copy(a.key[:], key)
		return a, nil
	}
	key, err := decodeStrkey(text, versionAccount)
	if err != nil {
		return address{}, err
	}
	a := address{}
	copy(a.key[:], key)
	return a, nil
}

func (a address) String() string {
	if a.contract {
		return encodeStrkey(versionContract, a.key[:])
	}
	return encodeStrkey(versionAccount, a.key[:])
}

// IsAddress reports whether text is a Stellar account (G...) or contract (C...) address.
func IsAddress(text string) bool {
	_, err := parseAddress(text)
	return err == nil
}

// Keypair is an ed25519 signing key in Stellar's format.
type Keypair struct {
	private ed25519.PrivateKey
}

// KeypairFromSecret reads a secret key (S...).
func KeypairFromSecret(secret string) (*Keypair, error) {
	seed, err := decodeStrkey(secret, versionSeed)
	if err != nil {
		return nil, errors.New("not a valid Stellar secret key (S...)")
	}
	return &Keypair{private: ed25519.NewKeyFromSeed(seed)}, nil
}

// RandomKeypair makes a new key.
func RandomKeypair() (*Keypair, error) {
	seed := make([]byte, ed25519.SeedSize)
	if _, err := rand.Read(seed); err != nil {
		return nil, err
	}
	return &Keypair{private: ed25519.NewKeyFromSeed(seed)}, nil
}

// PublicKey is the G... address.
func (k *Keypair) PublicKey() string { return encodeStrkey(versionAccount, k.raw()) }

// Secret is the S... secret key. Keep it out of logs.
func (k *Keypair) Secret() string { return encodeStrkey(versionSeed, k.private.Seed()) }

func (k *Keypair) raw() []byte { return k.private.Public().(ed25519.PublicKey) }

func (k *Keypair) sign(message []byte) []byte { return ed25519.Sign(k.private, message) }
