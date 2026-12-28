package org.oryne;

/** An error answer from the Oryne API. */
public class ApiException extends OryneException {
    private static final long serialVersionUID = 1L;
    private final int status;

    public ApiException(String message, int status) {
        super(message);
        this.status = status;
    }

    /** The HTTP status. */
    public int status() {
        return status;
    }
}
