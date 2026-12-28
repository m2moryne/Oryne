package org.oryne;

import java.math.BigInteger;

/** Token amounts: Stellar assets have 7 decimals, so 1 USDC is 10,000,000 base units. */
public final class Units {
    /** The precision of Stellar assets. */
    public static final int DECIMALS = 7;

    private Units() {}

    /**
     * {@code "0.008"} becomes {@code 80000}. Amounts are strings on purpose, never doubles:
     * money should not depend on 0.1 + 0.2 not being 0.3.
     *
     * @throws IllegalArgumentException if the text is not a plain non-negative decimal
     */
    public static long toBaseUnits(String amount) {
        return toBaseUnits(amount, DECIMALS);
    }

    public static long toBaseUnits(String amount, int decimals) {
        if (amount == null) throw new IllegalArgumentException("Invalid amount: null");
        int dot = amount.indexOf('.');
        String whole = dot < 0 ? amount : amount.substring(0, dot);
        String fraction = dot < 0 ? "" : amount.substring(dot + 1);
        if (!digits(whole) || (dot >= 0 && !digits(fraction))) {
            throw new IllegalArgumentException("Invalid amount: \"" + amount + "\"");
        }
        if (fraction.length() > decimals) {
            throw new IllegalArgumentException("Too many decimals in \"" + amount + "\"");
        }
        String padded = whole + fraction + "0".repeat(decimals - fraction.length());
        try {
            return new BigInteger(padded).longValueExact();
        } catch (ArithmeticException e) {
            throw new IllegalArgumentException("Amount out of range: \"" + amount + "\"");
        }
    }

    /** {@code 80000} becomes {@code "0.008"}. */
    public static String fromBaseUnits(long units) {
        return fromBaseUnits(units, DECIMALS);
    }

    public static String fromBaseUnits(long units, int decimals) {
        BigInteger magnitude = BigInteger.valueOf(units).abs();
        String text = magnitude.toString();
        if (text.length() <= decimals) text = "0".repeat(decimals - text.length() + 1) + text;
        String whole = text.substring(0, text.length() - decimals);
        String fraction = text.substring(text.length() - decimals).replaceAll("0+$", "");
        String sign = units < 0 ? "-" : "";
        return fraction.isEmpty() ? sign + whole : sign + whole + "." + fraction;
    }

    private static boolean digits(String text) {
        if (text.isEmpty()) return false;
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (c < '0' || c > '9') return false;
        }
        return true;
    }
}
