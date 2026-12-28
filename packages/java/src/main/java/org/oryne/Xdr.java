package org.oryne;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;
import java.util.Base64;

/**
 * The slice of Stellar XDR that paying needs, written by hand so the library depends on no
 * Stellar SDK and no SDK version. Every function here is checked byte for byte against test
 * vectors made by the reference SDK (packages/fixtures).
 */
final class Xdr {
    static final int SCV_VOID = 1;
    static final int SCV_I128 = 10;
    static final int SCV_BYTES = 13;
    static final int SCV_SYMBOL = 15;
    static final int SCV_VEC = 16;
    static final int SCV_MAP = 17;
    static final int SCV_ADDRESS = 18;

    static final int CRED_ADDRESS = 1;
    static final int CRED_ADDRESS_V2 = 2;

    static final int ENVELOPE_AUTH = 9; // ENVELOPE_TYPE_SOROBAN_AUTHORIZATION
    static final int ENVELOPE_AUTH_WITH_ADDRESS = 10; // ENVELOPE_TYPE_SOROBAN_AUTHORIZATION_WITH_ADDRESS

    private Xdr() {}

    /** Big-endian writer. */
    static final class Writer {
        private final ByteArrayOutputStream out = new ByteArrayOutputStream();

        Writer u32(long v) {
            out.write((int) (v >> 24));
            out.write((int) (v >> 16));
            out.write((int) (v >> 8));
            out.write((int) v);
            return this;
        }

        Writer i32(int v) {
            return u32(v & 0xffffffffL);
        }

        Writer i64(long v) {
            u32(v >>> 32);
            return u32(v & 0xffffffffL);
        }

        Writer raw(byte[] bytes) {
            out.writeBytes(bytes);
            return this;
        }

        Writer bool(boolean v) {
            return u32(v ? 1 : 0);
        }

        /** A length, the bytes, and zero padding up to a multiple of four. */
        Writer varOpaque(byte[] bytes) {
            u32(bytes.length);
            raw(bytes);
            for (int i = bytes.length; i % 4 != 0; i++) out.write(0);
            return this;
        }

        Writer scAddress(Strkey.Address a) {
            if (a.contract()) {
                i32(1);
            } else {
                i32(0); // SC_ADDRESS_TYPE_ACCOUNT
                i32(0); // PUBLIC_KEY_TYPE_ED25519
            }
            return raw(a.key());
        }

        Writer scvAddress(Strkey.Address a) {
            i32(SCV_ADDRESS);
            return scAddress(a);
        }

        Writer scvSymbol(String s) {
            i32(SCV_SYMBOL);
            return varOpaque(s.getBytes(StandardCharsets.US_ASCII));
        }

        Writer scvBytes(byte[] b) {
            i32(SCV_BYTES);
            return varOpaque(b);
        }

        Writer scvI128(long v) {
            i32(SCV_I128);
            i64(v < 0 ? -1 : 0);
            return i64(v);
        }

        byte[] bytes() {
            return out.toByteArray();
        }
    }

    /**
     * Signature::Agent: a contract enum variant with one value is vec[symbol, value], and a
     * struct is a map with symbol keys.
     */
    static byte[] agentSignatureScVal(byte[] publicKey, byte[] signature) {
        return new Writer()
                .i32(SCV_VEC)
                .u32(1) // present
                .u32(2) // two elements
                .scvSymbol("Agent")
                .i32(SCV_MAP)
                .u32(1) // present
                .u32(2) // two entries
                .scvSymbol("public_key")
                .scvBytes(publicKey)
                .scvSymbol("signature")
                .scvBytes(signature)
                .bytes();
    }

    /**
     * An unsigned transaction that calls token.transfer(from, to, amount), base64 encoded, for
     * simulation. {@code sequence} is the source account's current sequence number.
     */
    static String transferTransaction(
            String source, long sequence, String token, String from, String to, long amount, long maxTime) {
        Strkey.Address src = Strkey.parseAddress(source);
        if (src.contract()) throw new IllegalArgumentException("Simulation source must be a Stellar account (G...)");
        Writer w = new Writer();
        w.i32(2); // ENVELOPE_TYPE_TX
        w.i32(0); // KEY_TYPE_ED25519 (the source account)
        w.raw(src.key());
        w.u32(100); // fee: one operation at the base fee
        w.i64(sequence + 1); // the next sequence number
        w.i32(1); // PRECOND_TIME
        w.i64(0); // minTime
        w.i64(maxTime);
        w.i32(0); // MEMO_NONE
        w.u32(1); // one operation
        w.bool(false); // no operation source
        w.i32(24); // INVOKE_HOST_FUNCTION
        w.i32(0); // HOST_FUNCTION_TYPE_INVOKE_CONTRACT
        w.scAddress(Strkey.parseAddress(token));
        w.varOpaque("transfer".getBytes(StandardCharsets.US_ASCII));
        w.u32(3); // arguments
        w.scvAddress(Strkey.parseAddress(from));
        w.scvAddress(Strkey.parseAddress(to));
        w.scvI128(amount);
        w.u32(0); // no authorization entries yet
        w.i32(0); // transaction ext
        w.u32(0); // no signatures
        return Base64.getEncoder().encodeToString(w.bytes());
    }

    /** The key to look an account up in getLedgerEntries. */
    static String accountLedgerKey(String account) {
        Strkey.Address a = Strkey.parseAddress(account);
        if (a.contract()) throw new IllegalArgumentException("Not a Stellar account (G...)");
        Writer w = new Writer();
        w.i32(0); // LEDGER_ENTRY_TYPE_ACCOUNT
        w.i32(0); // PUBLIC_KEY_TYPE_ED25519
        w.raw(a.key());
        return Base64.getEncoder().encodeToString(w.bytes());
    }

    /** Reads the sequence number out of an account's ledger entry data. */
    static long accountSequence(String entryXdr) {
        byte[] raw;
        try {
            raw = Base64.getDecoder().decode(entryXdr);
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("Unexpected account entry from the RPC");
        }
        if (raw.length < 56 || ByteBuffer.wrap(raw).getInt(0) != 0) {
            throw new IllegalArgumentException("Unexpected account entry from the RPC");
        }
        // type(4) + accountID(36) + balance(8), then seqNum(8).
        return ByteBuffer.wrap(raw).getLong(48);
    }

    /** The part of a Soroban authorization entry that signing touches. */
    record AuthEntry(int kind, Strkey.Address address, long nonce, byte[] rest) {}

    static AuthEntry parseAuthEntry(String encoded) {
        byte[] raw;
        try {
            raw = Base64.getDecoder().decode(encoded);
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("Authorization entry is not base64");
        }
        ByteBuffer r = ByteBuffer.wrap(raw);
        try {
            int kind = r.getInt();
            if (kind != CRED_ADDRESS && kind != CRED_ADDRESS_V2) {
                throw new IllegalArgumentException("Unsupported authorization credentials type " + kind);
            }
            int scType = r.getInt();
            boolean contract;
            if (scType == 0) {
                r.getInt(); // PUBLIC_KEY_TYPE_ED25519
                contract = false;
            } else if (scType == 1) {
                contract = true;
            } else {
                throw new IllegalArgumentException("Unsupported address type " + scType);
            }
            byte[] key = new byte[32];
            r.get(key);
            long nonce = r.getLong();
            r.getInt(); // signatureExpirationLedger, replaced when signing
            if (r.getInt() != SCV_VOID) throw new IllegalArgumentException("Authorization entry is already signed");
            return new AuthEntry(kind, new Strkey.Address(contract, key), nonce, Arrays.copyOfRange(raw, r.position(), raw.length));
        } catch (java.nio.BufferUnderflowException e) {
            throw new IllegalArgumentException("Authorization entry is truncated");
        }
    }

    /**
     * Signs a simulated authorization entry as the agent: sets the expiry ledger, hashes the
     * entry's preimage for the network, signs the hash and writes the agent signature in,
     * leaving the invocation untouched.
     */
    static String signAuthEntry(String encoded, Keypair agent, long validUntil, String passphrase) {
        AuthEntry entry = parseAuthEntry(encoded);
        try {
            byte[] networkId = MessageDigest.getInstance("SHA-256").digest(passphrase.getBytes(StandardCharsets.UTF_8));
            Writer pre = new Writer();
            if (entry.kind() == CRED_ADDRESS) {
                pre.i32(ENVELOPE_AUTH).raw(networkId).i64(entry.nonce()).u32(validUntil);
            } else {
                pre.i32(ENVELOPE_AUTH_WITH_ADDRESS).raw(networkId).i64(entry.nonce()).u32(validUntil).scAddress(entry.address());
            }
            pre.raw(entry.rest());
            byte[] payload = MessageDigest.getInstance("SHA-256").digest(pre.bytes());
            byte[] signature = agentSignatureScVal(agent.rawPublicKey(), agent.sign(payload));

            Writer out = new Writer();
            out.u32(entry.kind()).scAddress(entry.address()).i64(entry.nonce()).u32(validUntil);
            out.raw(signature).raw(entry.rest());
            return Base64.getEncoder().encodeToString(out.bytes());
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
