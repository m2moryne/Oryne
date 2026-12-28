<?php

declare(strict_types=1);

namespace Oryne;

/** The user said no, or the connection failed. $code is "access_denied" when they declined. */
final class ConnectException extends OryneException
{
    public function __construct(public readonly string $code)
    {
        parent::__construct(
            $code === 'access_denied' ? 'The user declined to connect their wallet' : "Connecting failed: {$code}",
        );
    }
}
