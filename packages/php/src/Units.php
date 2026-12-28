<?php

declare(strict_types=1);

namespace Oryne;

/** Token amounts: Stellar assets have 7 decimals, so 1 USDC is 10,000,000 base units. */
final class Units
{
    public const DECIMALS = 7;

    /**
     * "0.008" becomes 80000. Amounts are strings on purpose, never floats: money should not
     * depend on 0.1 + 0.2 not being 0.3.
     *
     * @throws \InvalidArgumentException if the text is not a plain non-negative decimal
     */
    public static function toBaseUnits(string $amount, int $decimals = self::DECIMALS): int
    {
        if (!preg_match('/^(\d+)(?:\.(\d+))?$/D', $amount, $m)) {
            throw new \InvalidArgumentException("Invalid amount: \"{$amount}\"");
        }
        $fraction = $m[2] ?? '';
        if (strlen($fraction) > $decimals) {
            throw new \InvalidArgumentException("Too many decimals in \"{$amount}\"");
        }
        $digits = ltrim($m[1] . str_pad($fraction, $decimals, '0'), '0');
        if ($digits === '') {
            return 0;
        }
        // PHP_INT_MAX is 9223372036854775807: anything longer, or larger at the same length, overflows.
        $max = (string) PHP_INT_MAX;
        if (strlen($digits) > strlen($max) || (strlen($digits) === strlen($max) && strcmp($digits, $max) > 0)) {
            throw new \InvalidArgumentException("Amount out of range: \"{$amount}\"");
        }
        return (int) $digits;
    }

    /** 80000 becomes "0.008". */
    public static function fromBaseUnits(int $units, int $decimals = self::DECIMALS): string
    {
        $negative = $units < 0;
        $text = $negative ? ltrim((string) $units, '-') : (string) $units;
        if (strlen($text) <= $decimals) {
            $text = str_repeat('0', $decimals - strlen($text) + 1) . $text;
        }
        $whole = substr($text, 0, strlen($text) - $decimals);
        $fraction = rtrim(substr($text, strlen($text) - $decimals), '0');
        $out = $fraction === '' ? $whole : $whole . '.' . $fraction;
        return ($negative ? '-' : '') . $out;
    }
}
