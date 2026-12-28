package org.oryne;

/**
 * A payment the agent is about to sign.
 *
 * @param url the address that answered 402, after any redirects
 * @param requirements what the service asked for
 * @param amount in token units, e.g. {@code "0.05"}
 */
public record PaymentCheck(String url, PaymentRequirements requirements, String amount) {}
