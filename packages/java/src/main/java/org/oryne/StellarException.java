package org.oryne;

/** A failure from Stellar, with the contract error named when there is one. */
public class StellarException extends OryneException {
    private static final long serialVersionUID = 1L;
    private final String detail;
    private final String contractError;

    public StellarException(String message, String detail) {
        super(message + ": " + describe(detail));
        this.detail = detail;
        this.contractError = ContractErrors.name(detail);
    }

    private static String describe(String detail) {
        String name = ContractErrors.name(detail);
        if (name != null) return name;
        return detail.length() > 300 ? detail.substring(0, 300) : detail;
    }

    /** The raw error text from Stellar. */
    public String detail() {
        return detail;
    }

    /** The named contract error, such as {@code OverBudget}, or null. */
    public String contractError() {
        return contractError;
    }
}
