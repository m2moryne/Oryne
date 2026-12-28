<?php

declare(strict_types=1);

namespace Oryne;

/**
 * The payment format Oryne speaks, modelled on x402.
 *
 * 1. A service answers 402 Payment Required with payment requirements.
 * 2. The agent signs a Soroban authorization entry for token.transfer(from = its wallet, to = payTo,
 *    amount) with its own key and retries with the X-PAYMENT header.
 * 3. The service hands the payload to a facilitator, which submits the transfer. The wallet
 *    contract's __check_auth enforces the mandate.
 *
 * The agent's key never leaves the agent, and the facilitator can't change the payee or amount: they
 * are inside what the agent signed.
 */
final class Payment
{
    public const PAYMENT_HEADER = 'X-PAYMENT';
    public const PAYMENT_RESPONSE_HEADER = 'X-PAYMENT-RESPONSE';
    public const X402_VERSION = 1;
    public const SCHEME = 'exact';
    /** How long a signed payment stays valid, in ledgers (about 5 seconds each). */
    public const VALID_FOR_LEDGERS = 24;

    /** Encodes a value as a base64 JSON header. */
    public static function encodeHeader(mixed $value): string
    {
        return base64_encode(json_encode($value, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE));
    }

    /** Decodes a base64 JSON header. @throws \InvalidArgumentException if it isn't one */
    public static function decodeHeader(string $header): mixed
    {
        $raw = base64_decode($header, true);
        if ($raw === false) {
            throw new \InvalidArgumentException('Not a valid payment header');
        }
        try {
            return json_decode($raw, true, 512, JSON_THROW_ON_ERROR);
        } catch (\JsonException) {
            throw new \InvalidArgumentException('Not a valid payment header');
        }
    }

    /**
     * Builds the transfer, simulates it to get the authorization entry the wallet must sign, and signs
     * it with the agent key. $simulationSource is any funded account; it pays for nothing.
     *
     * @param array<string, mixed> $requirements
     *
     * @return array<string, mixed> the payload for the X-PAYMENT header
     *
     * @internal
     */
    public static function sign(
        Rpc $rpc,
        string $passphrase,
        Keypair $agent,
        string $wallet,
        array $requirements,
        string $simulationSource,
    ): array {
        $amountText = (string) ($requirements['maxAmountRequired'] ?? '');
        $amount = ctype_digit($amountText) && strlen($amountText) < 19 ? (int) $amountText : 0;
        if ($amount <= 0) {
            throw new OryneException('The service asked for an invalid amount');
        }
        $sequence = $rpc->accountSequence($simulationSource);
        $latest = $rpc->latestLedger();
        $tx = Xdr::transferTransaction(
            $simulationSource,
            $sequence,
            (string) $requirements['asset'],
            $wallet,
            (string) $requirements['payTo'],
            $amount,
            time() + 120,
        );
        $walletAddress = Strkey::parseAddress($wallet);
        foreach ($rpc->simulate($tx) as $encoded) {
            try {
                $entry = Xdr::parseAuthEntry($encoded);
            } catch (\InvalidArgumentException) {
                continue;
            }
            if ($entry['address'] !== $walletAddress) {
                continue;
            }
            $signed = Xdr::signAuthEntry($encoded, $agent, $latest + self::VALID_FOR_LEDGERS, $passphrase);
            return [
                'x402Version' => self::X402_VERSION,
                'scheme' => self::SCHEME,
                'network' => $requirements['network'],
                'payload' => ['from' => $wallet, 'authorization' => $signed],
            ];
        }
        throw new OryneException('The transfer did not ask the wallet for authorization');
    }
}
