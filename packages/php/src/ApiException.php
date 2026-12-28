<?php

declare(strict_types=1);

namespace Oryne;

/** An error answer from the Oryne API. */
final class ApiException extends OryneException
{
    public function __construct(string $message, public readonly int $status)
    {
        parent::__construct($message);
    }
}
