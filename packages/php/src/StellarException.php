<?php

declare(strict_types=1);

namespace Oryne;

/** A failure from Stellar, with the contract error named when there is one. */
final class StellarException extends OryneException
{
    /** The named contract error, such as OverBudget, or null. */
    public readonly ?string $contractError;

    public function __construct(string $message, public readonly string $detail)
    {
        $this->contractError = ContractErrors::name($detail);
        parent::__construct($message . ': ' . ($this->contractError ?? substr($detail, 0, 300)));
    }
}
