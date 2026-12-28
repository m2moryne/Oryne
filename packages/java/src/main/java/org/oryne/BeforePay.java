package org.oryne;

/** The last say before the agent signs a payment. */
@FunctionalInterface
public interface BeforePay {
    /** Returns null to pay, or the reason to refuse. */
    String check(PaymentCheck payment);
}
