package org.oryne;

import java.util.Arrays;

/** Stellar's string keys: a version byte, the payload and a CRC16 checksum, in base32. */
final class Strkey {
    static final int ACCOUNT = 6 << 3; // G...
    static final int SEED = 18 << 3; // S...
    static final int CONTRACT = 2 << 3; // C...

    private static final String ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

    private Strkey() {}

    /** A Stellar account (G...) or contract (C...) as raw bytes. */
    record Address(boolean contract, byte[] key) {
        @Override
        public boolean equals(Object other) {
            return other instanceof Address a && a.contract == contract && Arrays.equals(a.key, key);
        }

        @Override
        public int hashCode() {
            return Arrays.hashCode(key) * 31 + (contract ? 1 : 0);
        }

        @Override
        public String toString() {
            return encode(contract ? CONTRACT : ACCOUNT, key);
        }
    }

    static int crc16(byte[] data, int length) {
        int crc = 0;
        for (int n = 0; n < length; n++) {
            crc ^= (data[n] & 0xff) << 8;
            for (int i = 0; i < 8; i++) {
                crc = (crc & 0x8000) != 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
            }
        }
        return crc;
    }

    static String encode(int version, byte[] payload) {
        byte[] raw = new byte[payload.length + 3];
        raw[0] = (byte) version;
        System.arraycopy(payload, 0, raw, 1, payload.length);
        int sum = crc16(raw, payload.length + 1);
        raw[raw.length - 2] = (byte) sum; // little endian
        raw[raw.length - 1] = (byte) (sum >> 8);
        return base32Encode(raw);
    }

    static byte[] decode(String text, int version) {
        byte[] raw = text == null ? null : base32Decode(text);
        if (raw == null || raw.length != 35 || (raw[0] & 0xff) != version) {
            throw new IllegalArgumentException("Not a valid Stellar key: \"" + abbreviate(text) + "\"");
        }
        int sum = crc16(raw, 33);
        if ((raw[33] & 0xff) != (sum & 0xff) || (raw[34] & 0xff) != (sum >> 8)) {
            throw new IllegalArgumentException("Not a valid Stellar key (bad checksum): \"" + abbreviate(text) + "\"");
        }
        return Arrays.copyOfRange(raw, 1, 33);
    }

    static Address parseAddress(String text) {
        if (text != null && text.startsWith("C")) return new Address(true, decode(text, CONTRACT));
        return new Address(false, decode(text, ACCOUNT));
    }

    static boolean isAddress(String text) {
        try {
            parseAddress(text);
            return true;
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    private static String abbreviate(String text) {
        if (text == null) return "null";
        return text.length() > 12 ? text.substring(0, 6) + "…" : text;
    }

    private static String base32Encode(byte[] data) {
        StringBuilder out = new StringBuilder();
        int buffer = 0;
        int bits = 0;
        for (byte b : data) {
            buffer = (buffer << 8) | (b & 0xff);
            bits += 8;
            while (bits >= 5) {
                out.append(ALPHABET.charAt((buffer >> (bits - 5)) & 31));
                bits -= 5;
            }
        }
        if (bits > 0) out.append(ALPHABET.charAt((buffer << (5 - bits)) & 31));
        return out.toString();
    }

    private static byte[] base32Decode(String text) {
        byte[] out = new byte[text.length() * 5 / 8];
        int buffer = 0;
        int bits = 0;
        int index = 0;
        for (int i = 0; i < text.length(); i++) {
            int value = ALPHABET.indexOf(text.charAt(i));
            if (value < 0) return null;
            buffer = (buffer << 5) | value;
            bits += 5;
            if (bits >= 8) {
                if (index >= out.length) return null;
                out[index++] = (byte) (buffer >> (bits - 8));
                bits -= 8;
            }
        }
        return index == out.length ? out : null;
    }
}
