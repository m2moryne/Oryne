<?php

declare(strict_types=1);

namespace Oryne;

/**
 * An Oryne agent: an HTTP client that pays 402 Payment Required from the agent's wallet.
 *
 *     $agent = new Agent(secret: getenv('ORYNE_AGENT_SECRET'));
 *     $response = $agent->get('https://api.example.com/search?q=stellar');
 */
final class Agent
{
    /** The hosted Oryne API (Stellar testnet). */
    public const DEFAULT_API_URL = 'https://testnet-apiv1.oryne.org';

    private const DIRECTORY_TTL = 300;

    private readonly Keypair $keypair;
    private readonly string $apiUrl;
    private readonly ?int $maxPerRequest;
    private readonly PayeeRule $payees;
    private readonly HttpClient $http;
    /** @var array<string, mixed>|null */
    private ?array $info = null;
    /** @var array<string, array{at: int, listings: list<array{url: string, payTo: string}>}> */
    private array $listings = [];

    /**
     * @param string         $secret        the agent's secret key (S...)
     * @param string|null    $apiUrl        the Oryne API; defaults to ORYNE_API_URL, then the hosted testnet API
     * @param string|null    $maxPerRequest the most this client pays for one request, whatever a service asks, in token units, e.g. "1"
     * @param PayeeRule|null $payees        who the agent may pay; defaults to anyone
     * @param callable|null  $beforePay     the last say before signing: receives ['url', 'requirements', 'amount'] and returns
     *                                      null to pay, or the reason to refuse
     * @param callable|null  $onPayment     told as payments progress: receives ['type' => 'paying'|'paid'|'refused', 'amount', ...]
     * @param HttpClient|null $http         your own HTTP client
     */
    public function __construct(
        string $secret,
        ?string $apiUrl = null,
        ?string $maxPerRequest = null,
        ?PayeeRule $payees = null,
        private readonly mixed $beforePay = null,
        private readonly mixed $onPayment = null,
        ?HttpClient $http = null,
    ) {
        $this->keypair = Keypair::fromSecret($secret);
        $url = $apiUrl ?? (getenv('ORYNE_API_URL') ?: self::DEFAULT_API_URL);
        $this->apiUrl = rtrim($url, '/');
        $this->maxPerRequest = $maxPerRequest === null ? null : Units::toBaseUnits($maxPerRequest);
        $this->payees = $payees ?? PayeeRule::any();
        $this->http = $http ?? new CurlHttpClient();
    }

    /** The agent's G... address. */
    public function publicKey(): string
    {
        return $this->keypair->publicKey();
    }

    // ------------------------------------------------------------------ Oryne API

    /** @internal */
    public static function apiAuthHeader(Keypair $key, string $method, string $pathname, int $timestamp): string
    {
        $message = "oryne-agent\n{$method}\n{$pathname}\n{$timestamp}";
        return $key->publicKey() . '.' . $timestamp . '.' . base64_encode($key->sign($message));
    }

    /**
     * Calls the Oryne agent API; each request is signed with the agent key.
     *
     * @param array<string, mixed>|null $body
     *
     * @return array<string, mixed>
     */
    public function api(string $method, string $path, ?array $body = null): array
    {
        $url = $this->apiUrl . '/v1/agent' . $path;
        $pathname = (string) parse_url($url, PHP_URL_PATH);
        $headers = ['x-oryne-agent' => self::apiAuthHeader($this->keypair, strtoupper($method), $pathname, time())];
        $payload = null;
        if ($body !== null) {
            $headers['content-type'] = 'application/json';
            $payload = json_encode($body, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
        }
        $response = $this->http->send(strtoupper($method), $url, $headers, $payload);
        $data = $response->json() ?? [];
        if ($response->status >= 400) {
            $message = $data['error'] ?? null;
            throw new ApiException(is_string($message) ? $message : "Oryne API {$response->status}", $response->status);
        }
        return $data;
    }

    /**
     * The agent, its wallet, its limits and what it has left. Cached after the first call.
     *
     * @return array<string, mixed>
     */
    public function me(bool $refresh = false): array
    {
        if ($this->info === null || $refresh) {
            $this->info = $this->api('GET', '');
        }
        return $this->info;
    }

    /** @return list<array{url: string, payTo: string}> */
    private function directory(string $origin): array
    {
        $cached = $this->listings[$origin] ?? null;
        if ($cached !== null && time() - $cached['at'] < self::DIRECTORY_TTL) {
            return $cached['listings'];
        }
        $host = substr($origin, strpos($origin, '://') + 3);
        $response = $this->http->send('GET', $this->apiUrl . '/v1/services?host=' . rawurlencode($host));
        if ($response->status >= 400) {
            throw new ApiException("directory answered {$response->status}", $response->status);
        }
        $listings = [];
        foreach (($response->json()['services'] ?? []) as $service) {
            $listings[] = ['url' => (string) ($service['url'] ?? ''), 'payTo' => (string) ($service['payTo'] ?? '')];
        }
        $this->listings[$origin] = ['at' => time(), 'listings' => $listings];
        return $listings;
    }

    // ------------------------------------------------------------------ paying

    /**
     * A GET that pays a 402 from the agent's wallet.
     *
     * @param array<string, string> $headers
     */
    public function get(string $url, array $headers = []): HttpResponse
    {
        return $this->fetch($url, 'GET', $headers);
    }

    /**
     * Makes an HTTP request, paying a 402 from the agent's wallet and retrying.
     *
     * @param array<string, string> $headers
     * @param string|null           $maxPrice  refuse to pay more than this for this request, in token units, e.g. "0.10"
     * @param callable|null         $onPayment told about this request's payment, as well as the agent's own hook
     *
     * @throws PaymentRefusedException when the payment isn't made
     */
    public function fetch(
        string $url,
        string $method = 'GET',
        array $headers = [],
        ?string $body = null,
        ?string $maxPrice = null,
        ?callable $onPayment = null,
    ): HttpResponse {
        $emit = function (array $event) use ($onPayment): void {
            if ($this->onPayment !== null) {
                ($this->onPayment)($event);
            }
            if ($onPayment !== null) {
                $onPayment($event);
            }
        };

        $first = $this->http->send($method, $url, $headers, $body);
        if ($first->status !== 402) {
            return $first;
        }
        $challenge = $first->json();
        if ($challenge === null) {
            return $first;
        }
        $info = $this->me();
        $requirements = null;
        foreach (($challenge['accepts'] ?? []) as $option) {
            if (
                is_array($option)
                && ($option['scheme'] ?? null) === Payment::SCHEME
                && ($option['network'] ?? null) === ($info['network'] ?? null)
                && ($option['asset'] ?? null) === ($info['token'] ?? null)
            ) {
                $requirements = $option;
                break;
            }
        }
        if ($requirements === null) {
            return $first;
        }

        $amountText = (string) ($requirements['maxAmountRequired'] ?? '');
        if (!ctype_digit($amountText) || strlen($amountText) > 18) {
            throw new PaymentRefusedException('The service asked for an invalid amount', PaymentRefusedException::SOURCE_CLIENT, $requirements);
        }
        $units = (int) $amountText;
        $display = Units::fromBaseUnits($units);
        $checkedUrl = $first->url !== '' ? $first->url : $url;
        $refusal = $this->refusal($checkedUrl, $requirements, $units, $display, $maxPrice);
        if ($refusal !== null) {
            $emit(['type' => 'refused', 'amount' => $display, 'requirements' => $requirements, 'reason' => $refusal, 'source' => PaymentRefusedException::SOURCE_CLIENT]);
            throw new PaymentRefusedException($refusal, PaymentRefusedException::SOURCE_CLIENT, $requirements);
        }

        $emit(['type' => 'paying', 'amount' => $display, 'requirements' => $requirements]);
        $payload = Payment::sign(
            new Rpc((string) $info['rpcUrl'], $this->http),
            (string) $info['networkPassphrase'],
            $this->keypair,
            (string) $info['agent']['wallet'],
            $requirements,
            (string) $info['simulationSource'],
        );
        $paid = $this->http->send($method, $url, $headers + [Payment::PAYMENT_HEADER => Payment::encodeHeader($payload)], $body);

        $settlement = null;
        $receipt = $paid->header(Payment::PAYMENT_RESPONSE_HEADER);
        if ($receipt !== null) {
            try {
                $decoded = Payment::decodeHeader($receipt);
                $settlement = is_array($decoded) ? $decoded : null;
            } catch (\InvalidArgumentException) {
                $settlement = null; // an unreadable receipt is treated as no receipt
            }
        }
        if ($paid->status === 402) {
            $reason = $settlement['errorReason'] ?? null;
            if (!is_string($reason) || $reason === '') {
                $reason = ($paid->json() ?? [])['error'] ?? null;
            }
            if (!is_string($reason) || $reason === '') {
                $reason = 'Payment was not accepted';
            }
            $emit(['type' => 'refused', 'amount' => $display, 'requirements' => $requirements, 'settlement' => $settlement, 'reason' => $reason, 'source' => PaymentRefusedException::SOURCE_WALLET]);
            throw new PaymentRefusedException($reason, PaymentRefusedException::SOURCE_WALLET, $requirements);
        }
        if ($settlement !== null) {
            $emit(['type' => 'paid', 'amount' => $display, 'requirements' => $requirements, 'settlement' => $settlement]);
        }
        return $paid;
    }

    /** @param array<string, mixed> $requirements */
    private function refusal(string $url, array $requirements, int $units, string $display, ?string $maxPrice): ?string
    {
        if ($units <= 0) {
            return "Asks a payment of {$display}";
        }
        if ($this->maxPerRequest !== null && $units > $this->maxPerRequest) {
            return "Asks {$display}, above this client's maxPerRequest of " . Units::fromBaseUnits($this->maxPerRequest);
        }
        if ($maxPrice !== null) {
            try {
                $limit = Units::toBaseUnits($maxPrice);
            } catch (\InvalidArgumentException) {
                return "Invalid max price \"{$maxPrice}\"";
            }
            if ($units > $limit) {
                return "Asks {$display}, above the {$maxPrice} expected for this request";
            }
        }
        $payee = $this->payees->refusal($url, (string) ($requirements['payTo'] ?? ''), fn (string $origin): array => $this->directory($origin));
        if ($payee !== null) {
            return $payee;
        }
        if ($this->beforePay !== null) {
            $answer = ($this->beforePay)(['url' => $url, 'requirements' => $requirements, 'amount' => $display]);
            if (is_string($answer)) {
                return $answer === '' ? 'Refused by beforePay' : $answer;
            }
        }
        return null;
    }

    // ------------------------------------------------------------------ approvals

    /**
     * Asks the owner to approve a payment the mandate refused. Returns the pending approval.
     *
     * @return array<string, mixed>
     */
    public function requestApproval(string $payTo, string $amount, string $description, ?string $resource = null, ?string $reason = null): array
    {
        $body = ['payTo' => $payTo, 'amount' => $amount, 'description' => $description];
        if ($resource !== null) {
            $body['resource'] = $resource;
        }
        if ($reason !== null) {
            $body['reason'] = $reason;
        }
        return $this->api('POST', '/approvals', $body);
    }

    /** @return array<string, mixed> */
    public function approval(string $id): array
    {
        return $this->api('GET', '/approvals/' . rawurlencode($id));
    }

    /**
     * Polls until the owner decides or the timeout passes.
     *
     * @return array<string, mixed>
     */
    public function waitForApproval(string $id, float $timeoutSeconds = 600, float $intervalSeconds = 3): array
    {
        $deadline = microtime(true) + $timeoutSeconds;
        while (true) {
            $approval = $this->approval($id);
            if (($approval['status'] ?? '') !== 'pending' || microtime(true) > $deadline) {
                return $approval;
            }
            usleep((int) ($intervalSeconds * 1_000_000));
        }
    }
}
