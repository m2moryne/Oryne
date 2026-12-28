<?php

declare(strict_types=1);

namespace Oryne;

/** A payment was not made. Nothing moved. */
final class PaymentRefusedException extends OryneException
{
    /** This client declined to sign: a limit set in code, or a hook. */
    public const SOURCE_CLIENT = 'client';
    /** The wallet's contract, or the service, did not accept it. */
    public const SOURCE_WALLET = 'wallet';

    /**
     * @param string               $reason       why, for example OverBudget
     * @param string               $source       SOURCE_CLIENT or SOURCE_WALLET
     * @param array<string, mixed> $requirements what the service asked for
     */
    public function __construct(
        public readonly string $reason,
        public readonly string $source,
        public readonly array $requirements,
    ) {
        parent::__construct($reason);
    }
}
