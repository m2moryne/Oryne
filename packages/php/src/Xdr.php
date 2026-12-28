<?php

declare(strict_types=1);

namespace Oryne;

/**
 * The slice of Stellar XDR that paying needs, written by hand so the library depends on no Stellar
 * SDK and no SDK version. Every function here is checked byte for byte against test vectors made by
 * the reference SDK (packages/fixtures).
 *
 * @internal
 */
final class Xdr
{
    private const SCV_VOID = 1;
    private const SCV_I128 = 10;
    private const SCV_BYTES = 13;
    private const SCV_SYMBOL = 15;
    private const SCV_VEC = 16;
    private const SCV_MAP = 17;
    private const SCV_ADDRESS = 18;

    private const CRED_ADDRESS = 1;
    private const CRED_ADDRESS_V2 = 2;

    private const ENVELOPE_AUTH = 9; // ENVELOPE_TYPE_SOROBAN_AUTHORIZATION
    private const ENVELOPE_AUTH_WITH_ADDRESS = 10; // ENVELOPE_TYPE_SOROBAN_AUTHORIZATION_WITH_ADDRESS

    private static function u32(int $v): string
    {
        return pack('N', $v & 0xFFFFFFFF);
    }

    private static function i64(int $v): string
    {
        return pack('J', $v); // 8 bytes, big endian; negative numbers wrap as two's complement
    }

    /** A length, the bytes, and zero padding up to a multiple of four. */
    private static function varOpaque(string $bytes): string
    {
        return self::u32(strlen($bytes)) . $bytes . str_repeat("\0", (4 - strlen($bytes) % 4) % 4);
    }

    /** @param array{contract: bool, key: string} $a */
    private static function scAddress(array $a): string
    {
        return ($a['contract'] ? self::u32(1) : self::u32(0) . self::u32(0)) . $a['key'];
    }

    private static function scvSymbol(string $s): string
    {
        return self::u32(self::SCV_SYMBOL) . self::varOpaque($s);
    }

    private static function scvBytes(string $b): string
    {
        return self::u32(self::SCV_BYTES) . self::varOpaque($b);
    }

    /**
     * Signature::Agent: a contract enum variant with one value is vec[symbol, value], and a struct is
     * a map with symbol keys.
     */
    public static function agentSignatureScVal(string $publicKey, string $signature): string
    {
        return self::u32(self::SCV_VEC) . self::u32(1) . self::u32(2)
            . self::scvSymbol('Agent')
            . self::u32(self::SCV_MAP) . self::u32(1) . self::u32(2)
            . self::scvSymbol('public_key') . self::scvBytes($publicKey)
            . self::scvSymbol('signature') . self::scvBytes($signature);
    }

    /**
     * An unsigned transaction that calls token.transfer(from, to, amount), base64 encoded, for
     * simulation. $sequence is the source account's current sequence number.
     */
    public static function transferTransaction(
        string $source,
        int $sequence,
        string $token,
        string $from,
        string $to,
        int $amount,
        int $maxTime,
    ): string {
        $src = Strkey::parseAddress($source);
        if ($src['contract']) {
            throw new \InvalidArgumentException('Simulation source must be a Stellar account (G...)');
        }
        $tx = self::u32(2)                       // ENVELOPE_TYPE_TX
            . self::u32(0) . $src['key']         // KEY_TYPE_ED25519, the source account
            . self::u32(100)                     // fee: one operation at the base fee
            . self::i64($sequence + 1)           // the next sequence number
            . self::u32(1) . self::i64(0) . self::i64($maxTime) // PRECOND_TIME: minTime, maxTime
            . self::u32(0)                       // MEMO_NONE
            . self::u32(1)                       // one operation
            . self::u32(0)                       // no operation source
            . self::u32(24)                      // INVOKE_HOST_FUNCTION
            . self::u32(0)                       // HOST_FUNCTION_TYPE_INVOKE_CONTRACT
            . self::scAddress(Strkey::parseAddress($token))
            . self::varOpaque('transfer')
            . self::u32(3)                       // arguments
            . self::u32(self::SCV_ADDRESS) . self::scAddress(Strkey::parseAddress($from))
            . self::u32(self::SCV_ADDRESS) . self::scAddress(Strkey::parseAddress($to))
            . self::u32(self::SCV_I128) . self::i64($amount < 0 ? -1 : 0) . self::i64($amount)
            . self::u32(0)                       // no authorization entries yet
            . self::u32(0)                       // transaction ext
            . self::u32(0);                      // no signatures
        return base64_encode($tx);
    }

    /** The key to look an account up in getLedgerEntries. */
    public static function accountLedgerKey(string $account): string
    {
        $a = Strkey::parseAddress($account);
        if ($a['contract']) {
            throw new \InvalidArgumentException('Not a Stellar account (G...)');
        }
        return base64_encode(self::u32(0) . self::u32(0) . $a['key']); // LEDGER_ENTRY_TYPE_ACCOUNT, ed25519
    }

    /** Reads the sequence number out of an account's ledger entry data. */
    public static function accountSequence(string $entryXdr): int
    {
        $raw = base64_decode($entryXdr, true);
        if ($raw === false || strlen($raw) < 56 || unpack('N', $raw)[1] !== 0) {
            throw new \InvalidArgumentException('Unexpected account entry from the RPC');
        }
        // type(4) + accountID(36) + balance(8), then seqNum(8).
        return unpack('J', substr($raw, 48, 8))[1];
    }

    /**
     * The part of a Soroban authorization entry that signing touches.
     *
     * @return array{kind: int, address: array{contract: bool, key: string}, nonce: int, rest: string}
     */
    public static function parseAuthEntry(string $encoded): array
    {
        $raw = base64_decode($encoded, true);
        if ($raw === false) {
            throw new \InvalidArgumentException('Authorization entry is not base64');
        }
        $pos = 0;
        $u32 = static function () use ($raw, &$pos): int {
            if ($pos + 4 > strlen($raw)) {
                throw new \InvalidArgumentException('Authorization entry is truncated');
            }
            $v = unpack('N', $raw, $pos)[1];
            $pos += 4;
            return $v;
        };
        $take = static function (int $n) use ($raw, &$pos): string {
            if ($pos + $n > strlen($raw)) {
                throw new \InvalidArgumentException('Authorization entry is truncated');
            }
            $out = substr($raw, $pos, $n);
            $pos += $n;
            return $out;
        };
        $kind = $u32();
        if ($kind !== self::CRED_ADDRESS && $kind !== self::CRED_ADDRESS_V2) {
            throw new \InvalidArgumentException("Unsupported authorization credentials type {$kind}");
        }
        $scType = $u32();
        if ($scType === 0) {
            $u32(); // PUBLIC_KEY_TYPE_ED25519
            $contract = false;
        } elseif ($scType === 1) {
            $contract = true;
        } else {
            throw new \InvalidArgumentException("Unsupported address type {$scType}");
        }
        $key = $take(32);
        $nonce = unpack('J', $take(8))[1];
        $u32(); // signatureExpirationLedger, replaced when signing
        if ($u32() !== self::SCV_VOID) {
            throw new \InvalidArgumentException('Authorization entry is already signed');
        }
        return ['kind' => $kind, 'address' => ['contract' => $contract, 'key' => $key], 'nonce' => $nonce, 'rest' => substr($raw, $pos)];
    }

    /**
     * Signs a simulated authorization entry as the agent: sets the expiry ledger, hashes the entry's
     * preimage for the network, signs the hash and writes the agent signature in, leaving the
     * invocation untouched.
     */
    public static function signAuthEntry(string $encoded, Keypair $agent, int $validUntil, string $passphrase): string
    {
        $entry = self::parseAuthEntry($encoded);
        $networkId = hash('sha256', $passphrase, true);
        if ($entry['kind'] === self::CRED_ADDRESS) {
            $pre = self::u32(self::ENVELOPE_AUTH) . $networkId . self::i64($entry['nonce']) . self::u32($validUntil);
        } else {
            $pre = self::u32(self::ENVELOPE_AUTH_WITH_ADDRESS) . $networkId . self::i64($entry['nonce'])
                . self::u32($validUntil) . self::scAddress($entry['address']);
        }
        $payload = hash('sha256', $pre . $entry['rest'], true);
        $signature = self::agentSignatureScVal($agent->rawPublicKey(), $agent->sign($payload));
        $out = self::u32($entry['kind']) . self::scAddress($entry['address']) . self::i64($entry['nonce'])
            . self::u32($validUntil) . $signature . $entry['rest'];
        return base64_encode($out);
    }
}
