package org.oryne;

/**
 * A payment as it progresses.
 *
 * @param type {@code paying}, {@code paid} or {@code refused}
 * @param amount in token units
 * @param requirements what the service asked for
 * @param settlement the facilitator's answer, when there is one
 * @param reason why, for a refusal
 * @param source who refused, for a refusal
 */
public record PaymentEvent(
        String type,
        String amount,
        PaymentRequirements requirements,
        SettleResponse settlement,
        String reason,
        PaymentRefusedException.Source source) {}
