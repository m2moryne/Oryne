package org.oryne;

/** A payment was not made. Nothing moved. */
public class PaymentRefusedException extends OryneException {
    private static final long serialVersionUID = 1L;

    /** Who refused a payment. */
    public enum Source {
        /** This client declined to sign: a limit set in code, or a hook. */
        CLIENT,
        /** The wallet's contract, or the service, did not accept it. */
        WALLET
    }

    private final Source source;
    private final transient PaymentRequirements requirements;

    public PaymentRefusedException(String reason, Source source, PaymentRequirements requirements) {
        super(reason);
        this.source = source;
        this.requirements = requirements;
    }

    /** Why, for example {@code OverBudget}. */
    public String reason() {
        return getMessage();
    }

    public Source source() {
        return source;
    }

    /** What the service asked for. */
    public PaymentRequirements requirements() {
        return requirements;
    }
}
