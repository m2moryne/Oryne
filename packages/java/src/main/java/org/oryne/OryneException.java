package org.oryne;

/** Base of every error this library throws on purpose. */
public class OryneException extends RuntimeException {
    private static final long serialVersionUID = 1L;

    public OryneException(String message) {
        super(message);
    }

    public OryneException(String message, Throwable cause) {
        super(message, cause);
    }
}
