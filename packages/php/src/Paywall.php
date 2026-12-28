<?php

declare(strict_types=1);

namespace Oryne;

/**
 * Charge AI agents per request. Unpaid requests get 402 Payment Required with what to pay; paid ones
 * are settled through the Oryne facilitator (in about 5 seconds, final, no chargebacks) before your
 * code runs. Any x402 client can pay, not only Oryne agents.
 *
 *     $paywall = new Paywall(payTo: 'G...', facilitator: 'https://testnet-apiv1.oryne.org/v1/x402');
 *     $settlement = $paywall->guard('0.05', 'Search results');   // answers 402 itself when unpaid
 *     if ($settlement === null) { exit; }
 *     echo json_encode(['results' => [...]]);
 *
 * guard() is for plain PHP. For Laravel, Symfony, Slim and the rest, handle() decides what a request
 * owes and you send the answer.
 */
final class Paywall
{
    private readonly string $facilitator;
    private readonly HttpClient $http;
    /** @var array{network: string, asset: string, decimals: int}|null */
    private ?array $resolved = null;

    /**
     * @param string      $payTo       your Stellar address. A G... account needs a trustline to the token.
     * @param string      $facilitator the Oryne facilitator, e.g. https://testnet-apiv1.oryne.org/v1/x402
     * @param string|null $network     with $asset, skips asking the facilitator's API which network and token it uses
     */
    public function __construct(
        private readonly string $payTo,
        string $facilitator,
        ?string $network = null,
        ?string $asset = null,
        int $decimals = Units::DECIMALS,
        ?HttpClient $http = null,
    ) {
        if ($payTo === '' || $facilitator === '') {
            throw new \InvalidArgumentException('payTo and facilitator are required');
        }
        $this->facilitator = rtrim($facilitator, '/');
        $this->http = $http ?? new CurlHttpClient();
        if ($network !== null && $asset !== null) {
            $this->resolved = ['network' => $network, 'asset' => $asset, 'decimals' => $decimals];
        }
    }

    /** @return array{network: string, asset: string, decimals: int} */
    private function network(): array
    {
        if ($this->resolved !== null) {
            return $this->resolved;
        }
        $parts = parse_url($this->facilitator);
        $origin = ($parts['scheme'] ?? 'https') . '://' . ($parts['host'] ?? '') . (isset($parts['port']) ? ':' . $parts['port'] : '');
        try {
            $response = $this->http->send('GET', $origin . '/v1/info');
        } catch (OryneException $e) {
            throw new OryneException('The facilitator is unreachable: ' . $e->getMessage(), 0, $e);
        }
        $info = $response->json();
        if ($response->status >= 400 || $info === null) {
            throw new OryneException("Facilitator info answered {$response->status}");
        }
        $decimals = (int) ($info['tokenDecimals'] ?? Units::DECIMALS);
        return $this->resolved = [
            'network' => (string) ($info['network'] ?? ''),
            'asset' => (string) ($info['token'] ?? ''),
            'decimals' => $decimals > 0 ? $decimals : Units::DECIMALS,
        ];
    }

    /**
     * The payment a request to $resource must make, as in a 402's "accepts".
     *
     * @return array<string, mixed>
     */
    public function requirements(string $price, string $resource, ?string $description = null): array
    {
        $net = $this->network();
        $required = [
            'scheme' => Payment::SCHEME,
            'network' => $net['network'],
            'asset' => $net['asset'],
            'maxAmountRequired' => (string) Units::toBaseUnits($price, $net['decimals']),
            'payTo' => $this->payTo,
            'resource' => $resource,
        ];
        if ($description !== null && $description !== '') {
            $required['description'] = $description;
        }
        $required['facilitator'] = $this->facilitator;
        $required['maxTimeoutSeconds'] = 60;
        return $required;
    }

    /**
     * Settles a payment through the facilitator. It never throws for a bad payment: it says why instead.
     *
     * @param array<string, mixed> $required
     *
     * @return array<string, mixed>
     */
    public function settle(string $paymentHeader, array $required): array
    {
        try {
            $payload = Payment::decodeHeader($paymentHeader);
        } catch (\InvalidArgumentException) {
            return ['success' => false, 'errorReason' => 'Malformed X-PAYMENT header'];
        }
        try {
            $response = $this->http->send(
                'POST',
                $this->facilitator . '/settle',
                ['content-type' => 'application/json'],
                json_encode(['paymentPayload' => $payload, 'paymentRequirements' => $required], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES),
            );
        } catch (OryneException $e) {
            return ['success' => false, 'errorReason' => 'Facilitator unreachable: ' . $e->getMessage()];
        }
        if ($response->status >= 400) {
            return ['success' => false, 'errorReason' => "Facilitator {$response->status}"];
        }
        return $response->json() ?? ['success' => false, 'errorReason' => 'Facilitator sent an unreadable answer'];
    }

    /**
     * Handles one request: a 402 with what to pay, or paid (settled) and let through.
     *
     * @return array{paid: bool, status: int, body: ?array<string, mixed>, receipt: ?string, settlement: ?array<string, mixed>}
     *
     * @throws OryneException only when the paywall itself can't work (the facilitator's network can't be found out)
     */
    public function handle(string $price, string $url, ?string $paymentHeader, ?string $description = null): array
    {
        $required = $this->requirements($price, $url, $description);
        $challenge = static fn (string $reason): array => ['x402Version' => Payment::X402_VERSION, 'error' => $reason, 'accepts' => [$required]];
        if ($paymentHeader === null || $paymentHeader === '') {
            return ['paid' => false, 'status' => 402, 'body' => $challenge('Payment required'), 'receipt' => null, 'settlement' => null];
        }
        $settlement = $this->settle($paymentHeader, $required);
        $receipt = Payment::encodeHeader($settlement);
        if (empty($settlement['success'])) {
            $reason = $settlement['errorReason'] ?? '';
            $reason = is_string($reason) && $reason !== '' ? $reason : 'Payment was not accepted';
            return ['paid' => false, 'status' => 402, 'body' => $challenge($reason), 'receipt' => $receipt, 'settlement' => $settlement];
        }
        return ['paid' => true, 'status' => 200, 'body' => null, 'receipt' => $receipt, 'settlement' => $settlement];
    }

    /**
     * For plain PHP: charges $price for the current request. Returns the settlement when paid. When
     * not, it has already answered 402 (and returns null), so stop there.
     *
     * @param callable|null             $send      how to answer an unpaid request: receives status, headers, body (defaults to PHP's own output)
     * @param callable|null             $setHeader how to add the receipt to a paid response: receives name, value (defaults to header())
     * @param array<string, mixed>|null $server    defaults to $_SERVER
     *
     * @return array<string, mixed>|null
     */
    public function guard(string $price, ?string $description = null, ?callable $send = null, ?array $server = null, ?callable $setHeader = null): ?array
    {
        $server ??= $_SERVER;
        $send ??= static function (int $status, array $headers, string $body): void {
            http_response_code($status);
            foreach ($headers as $name => $value) {
                header("{$name}: {$value}");
            }
            echo $body;
        };
        $setHeader ??= static function (string $name, string $value): void {
            header("{$name}: {$value}");
        };
        try {
            $result = $this->handle($price, self::resourceUrl($server), $server['HTTP_X_PAYMENT'] ?? null, $description);
        } catch (OryneException) {
            $send(503, ['content-type' => 'text/plain; charset=utf-8'], 'payments are unavailable right now');
            return null;
        }
        if (!$result['paid']) {
            $headers = ['content-type' => 'application/json'];
            if ($result['receipt'] !== null) {
                $headers[Payment::PAYMENT_RESPONSE_HEADER] = $result['receipt'];
            }
            $send($result['status'], $headers, json_encode($result['body'], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES));
            return null;
        }
        if ($result['receipt'] !== null) {
            $setHeader(Payment::PAYMENT_RESPONSE_HEADER, $result['receipt']);
        }
        return $result['settlement'];
    }

    /**
     * The address the client asked for, including behind a proxy.
     *
     * @param array<string, mixed> $server
     */
    public static function resourceUrl(array $server): string
    {
        $forwarded = (string) ($server['HTTP_X_FORWARDED_PROTO'] ?? '');
        $scheme = $forwarded !== ''
            ? trim(explode(',', $forwarded)[0])
            : (!empty($server['HTTPS']) && $server['HTTPS'] !== 'off' ? 'https' : 'http');
        return $scheme . '://' . ($server['HTTP_HOST'] ?? 'localhost') . ($server['REQUEST_URI'] ?? '/');
    }
}
