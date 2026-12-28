<?php

declare(strict_types=1);

namespace Oryne;

/** The callback did not start from your app's request. */
final class StateMismatchException extends OryneException
{
    public function __construct()
    {
        parent::__construct('The state does not match: this did not start from your app');
    }
}
