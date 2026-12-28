package org.oryne;

import java.math.BigInteger;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.spec.PKCS8EncodedKeySpec;
import java.util.Arrays;

/** An ed25519 signing key in Stellar's format. */
public final class Keypair {
    // PKCS#8 wrapper for an Ed25519 seed, so the JDK can sign with it.
    private static final byte[] PKCS8_PREFIX = {
        0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20
    };

    private final byte[] seed;
    private final byte[] publicKey;
    private final PrivateKey privateKey;

    private Keypair(byte[] seed) {
        this.seed = seed.clone();
        this.publicKey = Ed25519.publicKey(seed);
        try {
            byte[] pkcs8 = Arrays.copyOf(PKCS8_PREFIX, PKCS8_PREFIX.length + 32);
            System.arraycopy(seed, 0, pkcs8, PKCS8_PREFIX.length, 32);
            this.privateKey = KeyFactory.getInstance("Ed25519").generatePrivate(new PKCS8EncodedKeySpec(pkcs8));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("This JDK cannot do Ed25519", e);
        }
    }

    /** Reads a secret key ({@code S...}). */
    public static Keypair fromSecret(String secret) {
        try {
            return new Keypair(Strkey.decode(secret, Strkey.SEED));
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("Not a valid Stellar secret key (S...)");
        }
    }

    /** Makes a new key. */
    public static Keypair random() {
        byte[] seed = new byte[32];
        new SecureRandom().nextBytes(seed);
        return new Keypair(seed);
    }

    /** The {@code G...} address. */
    public String publicKey() {
        return Strkey.encode(Strkey.ACCOUNT, publicKey);
    }

    /** The {@code S...} secret key. Keep it out of logs. */
    public String secret() {
        return Strkey.encode(Strkey.SEED, seed);
    }

    byte[] rawPublicKey() {
        return publicKey.clone();
    }

    byte[] sign(byte[] message) {
        try {
            Signature signature = Signature.getInstance("Ed25519");
            signature.initSign(privateKey);
            signature.update(message);
            return signature.sign();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("Signing failed", e);
        }
    }

    @Override
    public String toString() {
        return "Keypair[" + publicKey() + "]";
    }

    /**
     * The JDK signs with Ed25519 but cannot derive a public key from a seed, so this does
     * (RFC 8032, section 5.1.5) with plain integer arithmetic. It runs once per key.
     */
    static final class Ed25519 {
        private static final BigInteger P = BigInteger.TWO.pow(255).subtract(BigInteger.valueOf(19));
        private static final BigInteger D =
                BigInteger.valueOf(-121665).multiply(BigInteger.valueOf(121666).modInverse(P)).mod(P);
        private static final BigInteger[] BASE = {
            new BigInteger("15112221349535400772501151409588531511454012693041857206046113283949847762202"),
            new BigInteger("46316835694926478169428394003475163141307993866256225615783033603165251855960"),
        };

        private Ed25519() {}

        private static BigInteger[] add(BigInteger[] a, BigInteger[] b) {
            BigInteger xy = D.multiply(a[0]).multiply(b[0]).multiply(a[1]).multiply(b[1]).mod(P);
            BigInteger x = a[0].multiply(b[1]).add(b[0].multiply(a[1])).multiply(BigInteger.ONE.add(xy).modInverse(P)).mod(P);
            BigInteger y = a[1].multiply(b[1]).add(a[0].multiply(b[0]))
                    .multiply(BigInteger.ONE.subtract(xy).mod(P).modInverse(P)).mod(P);
            return new BigInteger[] {x, y};
        }

        static byte[] publicKey(byte[] seed) {
            try {
                byte[] h = MessageDigest.getInstance("SHA-512").digest(seed);
                h[0] &= (byte) 248;
                h[31] &= 127;
                h[31] |= 64;
                byte[] reversed = new byte[32];
                for (int i = 0; i < 32; i++) reversed[i] = h[31 - i];
                BigInteger scalar = new BigInteger(1, reversed);

                BigInteger[] result = {BigInteger.ZERO, BigInteger.ONE}; // the identity
                BigInteger[] power = BASE;
                for (int bit = 0; bit < 255; bit++) {
                    if (scalar.testBit(bit)) result = add(result, power);
                    power = add(power, power);
                }
                byte[] y = result[1].toByteArray(); // big endian, maybe with a sign byte
                byte[] encoded = new byte[32];
                for (int i = 0; i < 32 && i < y.length; i++) encoded[i] = y[y.length - 1 - i];
                if (result[0].testBit(0)) encoded[31] |= (byte) 0x80;
                return encoded;
            } catch (GeneralSecurityException e) {
                throw new IllegalStateException(e);
            }
        }
    }
}
