<?php

declare(strict_types=1);

namespace Oryne\Tests;

use Oryne\Agent;
use Oryne\ApiException;
use Oryne\HttpClient;
use Oryne\HttpResponse;
use Oryne\Keypair;
use Oryne\OryneException;
use Oryne\Payment;
use Oryne\PaymentRefusedException;
use Oryne\PayeeRule;
use Oryne\Paywall;
use Oryne\Rpc;
use Oryne\StellarException;
use PHPUnit\Framework\TestCase;

/** An in-memory HTTP client: routes a request to a closure by URL prefix, and keeps a log. */
final class FakeHttp implements HttpClient
{
    /** @var array<string, callable(string, string, array<string, string>, ?string): HttpResponse> */
    public array $routes = [];
    /** @var list<array{method: string, url: string, headers: array<string, string>, body: ?string}> */
    public array $log = [];

    public function send(string $method, string $url, array $headers = [], ?string $body = null): HttpResponse
    {
        $this->log[] = ['method' => $method, 'url' => $url, 'headers' => $headers, 'body' => $body];
        foreach ($this->routes as $prefix => $handler) {
            if (str_starts_with($url, $prefix)) {
                return $handler($method, $url, array_change_key_case($headers, CASE_LOWER), $body);
            }
        }
        throw new OryneException("Request failed: nothing is listening at {$url}");
    }
}

function json(int $status, mixed $data, array $headers = [], string $url = ''): HttpResponse
{
    return new HttpResponse($status, is_string($data) ? $data : json_encode($data, JSON_THROW_ON_ERROR), $headers, $url);
}

/** The whole payment, offline: a fake Stellar RPC, Oryne API and paid service. */
final class FlowTest extends TestCase
{
    private const RPC = 'https://rpc.test';
    private const API = 'https://api.test';
    private const SERVICE = 'https://service.test';

    /** @var array<string, mixed> */
    private static array $v;
    private FakeHttp $http;
    /** @var array<string, mixed> */
    private array $unsigned;
    private ?string $paymentHeader = null;
    private int $serviceStatus = 200;
    private ?string $serviceReason = null;
    private string $network = 'stellar-testnet';
    private string $directoryPayTo = '';
    private int $simulations = 0;
    private int $approvalPolls = 0;

    public static function setUpBeforeClass(): void
    {
        self::$v = json_decode((string) file_get_contents(__DIR__ . '/../../fixtures/conformance.json'), true, 512, JSON_THROW_ON_ERROR);
    }

    protected function setUp(): void
    {
        $this->http = new FakeHttp();
        $this->unsigned = self::$v['signEntry'][0]; // legacy credentials, valid until 61000100
        $this->directoryPayTo = self::$v['payee'];
        $this->paymentHeader = null;
        $this->serviceStatus = 200;
        $this->serviceReason = null;
        $this->network = 'stellar-testnet';
        $this->simulations = 0;
        $this->approvalPolls = 0;

        $this->http->routes[self::RPC] = function (string $method, string $url, array $headers, ?string $body): HttpResponse {
            $call = json_decode((string) $body, true);
            switch ($call['method']) {
                case 'getLedgerEntries':
                    $result = ['entries' => [['xdr' => self::$v['accountEntry']['xdr']]]];
                    break;
                case 'getLatestLedger':
                    $result = ['sequence' => $this->unsigned['validUntil'] - Payment::VALID_FOR_LEDGERS];
                    break;
                case 'simulateTransaction':
                    $this->simulations++;
                    $result = ['results' => [['auth' => [$this->unsigned['unsigned']]]]];
                    break;
                default:
                    return json(400, []);
            }
            return json(200, ['jsonrpc' => '2.0', 'id' => 1, 'result' => $result]);
        };

        $this->http->routes[self::API] = function (string $method, string $url, array $headers, ?string $body): HttpResponse {
            $path = parse_url($url, PHP_URL_PATH);
            if ($path === '/v1/agent' && $method === 'GET') {
                return json(200, [
                    'agent' => ['publicKey' => self::$v['agentPublicKey'], 'wallet' => self::$v['wallet'], 'name' => 'Test'],
                    'network' => $this->network,
                    'rpcUrl' => self::RPC,
                    'networkPassphrase' => self::$v['passphrase'],
                    'token' => self::$v['token'],
                    'simulationSource' => self::$v['source'],
                    'walletBalance' => '10',
                ]);
            }
            if ($path === '/v1/agent/approvals' && $method === 'POST') {
                $in = json_decode((string) $body, true);
                return json(201, ['id' => 'apr_1', 'status' => 'pending', 'amount' => $in['amount'], 'payee' => $in['payTo'], 'description' => $in['description']]);
            }
            if ($path === '/v1/agent/approvals/apr_1') {
                return json(200, ['id' => 'apr_1', 'status' => ++$this->approvalPolls >= 3 ? 'approved' : 'pending']);
            }
            if ($path === '/v1/services') {
                return json(200, ['services' => [['url' => self::SERVICE . '/data', 'payTo' => $this->directoryPayTo]]]);
            }
            return json(404, ['error' => 'Nothing here']);
        };

        $this->http->routes[self::SERVICE] = function (string $method, string $url, array $headers, ?string $body): HttpResponse {
            $header = $headers['x-payment'] ?? null;
            if ($header === null) {
                return json(402, ['x402Version' => 1, 'accepts' => [[
                    'scheme' => 'exact', 'network' => 'stellar-testnet', 'asset' => self::$v['token'],
                    'payTo' => self::$v['payee'], 'maxAmountRequired' => '80000', 'resource' => $url,
                ]]], [], $url);
            }
            $this->paymentHeader = $header;
            $settle = ['success' => $this->serviceStatus === 200, 'transaction' => 'txhash', 'payer' => self::$v['wallet']];
            if ($this->serviceReason !== null) {
                $settle['errorReason'] = $this->serviceReason;
            }
            return json(
                $this->serviceStatus,
                $this->serviceStatus === 200 ? 'paid:' . $body : ['error' => 'nope'],
                ['x-payment-response' => Payment::encodeHeader($settle)],
                $url,
            );
        };
    }

    /** @param array<string, mixed> $extra */
    private function agent(array $extra = []): Agent
    {
        return new Agent(
            secret: self::$v['agentSecret'],
            apiUrl: self::API,
            maxPerRequest: $extra['maxPerRequest'] ?? null,
            payees: $extra['payees'] ?? null,
            beforePay: $extra['beforePay'] ?? null,
            onPayment: $extra['onPayment'] ?? null,
            http: $this->http,
        );
    }

    public function testAgentPaysA402(): void
    {
        $events = [];
        $agent = $this->agent(['onPayment' => function (array $e) use (&$events): void {
            $events[] = $e['type'] . ':' . $e['amount'];
        }]);
        $res = $agent->get(self::SERVICE . '/data');
        $this->assertSame(200, $res->status);
        $this->assertSame('paid:', $res->body);
        $this->assertSame(['paying:0.008', 'paid:0.008'], $events);

        $payload = Payment::decodeHeader((string) $this->paymentHeader);
        // The entry the agent signed is exactly what the reference SDK signs.
        $this->assertSame($this->unsigned['signed'], $payload['payload']['authorization']);
        $this->assertSame(self::$v['wallet'], $payload['payload']['from']);
        $this->assertSame('stellar-testnet', $payload['network']);
        $this->assertSame('exact', $payload['scheme']);
        $this->assertSame(1, $payload['x402Version']);
        $this->assertSame(1, $this->simulations);
        foreach ($this->http->log as $request) {
            if (str_starts_with($request['url'], self::API)) {
                $this->assertStringStartsWith(self::$v['agentPublicKey'] . '.', $request['headers']['x-oryne-agent'] ?? '');
            }
        }
    }

    public function testAgentReplaysTheBody(): void
    {
        $res = $this->agent()->fetch(self::SERVICE . '/data', 'POST', [], 'hello');
        $this->assertSame('paid:hello', $res->body);
    }

    public function testAgentLeavesOtherAnswersAlone(): void
    {
        $this->http->routes['https://plain.test'] = fn (): HttpResponse => json(200, 'free');
        $this->assertSame('free', $this->agent()->get('https://plain.test/')->body);

        $this->http->routes['https://odd.test'] = fn (): HttpResponse => json(402, 'pay us somehow');
        $odd = $this->agent()->get('https://odd.test/');
        $this->assertSame(402, $odd->status);
        $this->assertSame('pay us somehow', $odd->body);

        $this->network = 'stellar-mainnet'; // a 402 for a different network is handed back untouched
        $res = $this->agent()->get(self::SERVICE . '/data');
        $this->assertSame(402, $res->status);
        $this->assertStringContainsString('accepts', $res->body);
    }

    public function testAgentRefusesBeforeSigning(): void
    {
        $seen = [];
        $record = function (array $e) use (&$seen): void {
            $seen[] = $e['type'];
        };
        $cases = [
            "above this client's maxPerRequest of 0.001" => $this->agent(['maxPerRequest' => '0.001', 'onPayment' => $record]),
            "is not in this agent's allowed payees" => $this->agent(['payees' => PayeeRule::only(self::$v['wallet']), 'onPayment' => $record]),
            'not today' => $this->agent(['onPayment' => $record, 'beforePay' => function (array $p): string {
                $this->assertSame('0.008', $p['amount']);
                $this->assertSame(self::$v['payee'], $p['requirements']['payTo']);
                return 'not today';
            }]),
        ];
        foreach ($cases as $reason => $agent) {
            try {
                $agent->get(self::SERVICE . '/data');
                $this->fail("expected a refusal: {$reason}");
            } catch (PaymentRefusedException $e) {
                $this->assertSame(PaymentRefusedException::SOURCE_CLIENT, $e->source);
                $this->assertStringContainsString($reason, $e->reason);
            }
        }
        try {
            $this->agent()->fetch(self::SERVICE . '/data', maxPrice: '0.005');
            $this->fail('expected a refusal');
        } catch (PaymentRefusedException $e) {
            $this->assertStringContainsString('above the 0.005 expected', $e->reason);
        }
        $this->assertSame(['refused', 'refused', 'refused'], $seen);
        $this->assertSame(0, $this->simulations);
        $this->assertNull($this->paymentHeader);
    }

    public function testAgentPayeeRules(): void
    {
        $this->assertSame(200, $this->agent(['payees' => PayeeRule::only(self::$v['payee'])])->get(self::SERVICE . '/data')->status);
        $this->assertSame(200, $this->agent(['payees' => PayeeRule::directory()])->get(self::SERVICE . '/data')->status);
        $this->directoryPayTo = self::$v['wallet']; // the directory now lists a different address than the 402 asks for
        try {
            $this->agent(['payees' => PayeeRule::directory()])->get(self::SERVICE . '/data');
            $this->fail('expected a refusal');
        } catch (PaymentRefusedException $e) {
            $this->assertStringContainsString('directory listing pays', $e->reason);
        }
    }

    public function testWalletRefusal(): void
    {
        $this->serviceStatus = 402;
        $this->serviceReason = 'OverBudget';
        $events = [];
        try {
            $this->agent(['onPayment' => function (array $e) use (&$events): void {
                $events[] = $e;
            }])->get(self::SERVICE . '/data');
            $this->fail('expected a refusal');
        } catch (PaymentRefusedException $e) {
            $this->assertSame(PaymentRefusedException::SOURCE_WALLET, $e->source);
            $this->assertSame('OverBudget', $e->reason);
            $this->assertSame(self::$v['payee'], $e->requirements['payTo']);
        }
        $this->assertSame('refused', end($events)['type']);
    }

    public function testApiErrorsAndMe(): void
    {
        $agent = $this->agent();
        $info = $agent->me();
        $this->assertSame(self::$v['wallet'], $info['agent']['wallet']);
        $this->assertSame(self::$v['token'], $info['token']);
        try {
            $agent->api('GET', '/nope');
            $this->fail('expected an ApiException');
        } catch (ApiException $e) {
            $this->assertSame(404, $e->status);
            $this->assertSame('Nothing here', $e->getMessage());
        }
        $this->expectException(\InvalidArgumentException::class);
        new Agent(secret: 'nonsense');
    }

    public function testApprovals(): void
    {
        $agent = $this->agent();
        $pending = $agent->requestApproval(self::$v['payee'], '5', 'big report');
        $this->assertSame('pending', $pending['status']);
        $this->assertSame('5', $pending['amount']);
        $this->assertSame('approved', $agent->waitForApproval($pending['id'], 5, 0.001)['status']);
        $this->approvalPolls = -1000;
        $this->assertSame('pending', $agent->waitForApproval($pending['id'], 0.03, 0.005)['status']);
    }

    public function testRpcErrors(): void
    {
        $failing = new FakeHttp();
        $failing->routes[self::RPC] = function (string $method, string $url, array $headers, ?string $body): HttpResponse {
            $call = json_decode((string) $body, true);
            return json(200, ['result' => match ($call['method']) {
                'getLedgerEntries' => ['entries' => [['xdr' => self::$v['accountEntry']['xdr']]]],
                'getLatestLedger' => ['sequence' => 5],
                default => ['error' => 'HostError: Error(Contract, #7)'],
            }]);
        };
        $requirements = ['network' => 'stellar-testnet', 'asset' => self::$v['token'], 'payTo' => self::$v['payee'], 'maxAmountRequired' => '80000'];
        try {
            Payment::sign(new Rpc(self::RPC, $failing), self::$v['passphrase'], Keypair::fromSecret(self::$v['agentSecret']), self::$v['wallet'], $requirements, self::$v['source']);
            $this->fail('expected a StellarException');
        } catch (StellarException $e) {
            $this->assertSame('OverPerTxLimit', $e->contractError);
        }
        try {
            Payment::sign(new Rpc(self::RPC, $failing), self::$v['passphrase'], Keypair::fromSecret(self::$v['agentSecret']), self::$v['wallet'], ['maxAmountRequired' => '0'] + $requirements, self::$v['source']);
            $this->fail('a zero amount was signed');
        } catch (OryneException $e) {
            $this->assertStringContainsString('invalid amount', $e->getMessage());
        }
        $dead = new Rpc('https://nowhere.test', new FakeHttp());
        $this->expectException(OryneException::class);
        $dead->latestLedger();
    }

    // ------------------------------------------------------------------ merchant

    /** @return array{0: Paywall, 1: FakeHttp, 2: \stdClass} the third has infoHits and settled, updated as the facilitator is called */
    private function paywall(callable $settle, bool $network = true): array
    {
        $http = new FakeHttp();
        $state = new \stdClass();
        $state->infoHits = 0;
        $state->settled = [];
        $http->routes['https://facilitator.test'] = function (string $method, string $url, array $headers, ?string $body) use ($settle, $state): HttpResponse {
            $path = parse_url($url, PHP_URL_PATH);
            if ($path === '/v1/info') {
                $state->infoHits++;
                return json(200, ['network' => 'stellar-testnet', 'token' => self::$v['token'], 'tokenDecimals' => 7]);
            }
            if ($path === '/v1/x402/settle') {
                $state->settled[] = (string) $body;
                return $settle();
            }
            return json(404, []);
        };
        $paywall = new Paywall(
            payTo: self::$v['payee'],
            facilitator: 'https://facilitator.test/v1/x402/',
            network: $network ? 'stellar-testnet' : null,
            asset: $network ? self::$v['token'] : null,
            http: $http,
        );
        return [$paywall, $http, $state];
    }

    private static function validHeader(): string
    {
        return Payment::encodeHeader(['x402Version' => 1, 'scheme' => 'exact', 'network' => 'stellar-testnet', 'payload' => ['from' => 'C', 'authorization' => 'AAAA']]);
    }

    public function testPaywallGuard(): void
    {
        [$paywall, , $state] = $this->paywall(fn (): HttpResponse => json(200, ['success' => true, 'transaction' => 'txhash', 'payer' => self::$v['wallet']]), false);
        $server = ['HTTP_HOST' => 'shop.test', 'REQUEST_URI' => '/search?q=x', 'HTTPS' => 'on'];

        // Unpaid: 402 with the price.
        $sent = [];
        $send = function (int $status, array $headers, string $body) use (&$sent): void {
            $sent = ['status' => $status, 'headers' => $headers, 'body' => json_decode($body, true)];
        };
        $this->assertNull($paywall->guard('0.05', 'Search results', $send, $server));
        $this->assertSame(402, $sent['status']);
        $this->assertSame('Payment required', $sent['body']['error']);
        $a = $sent['body']['accepts'][0];
        $this->assertSame(self::$v['requirements']['maxAmountRequired'], $a['maxAmountRequired']);
        $this->assertSame(self::$v['payee'], $a['payTo']);
        $this->assertSame(self::$v['token'], $a['asset']);
        $this->assertSame('stellar-testnet', $a['network']);
        $this->assertSame('Search results', $a['description']);
        $this->assertSame('https://facilitator.test/v1/x402', $a['facilitator']);
        $this->assertSame('https://shop.test/search?q=x', $a['resource']);

        // Paid: settled through the facilitator, then the page runs.
        $headers = [];
        $settlement = $paywall->guard('0.05', 'Search results', $send, $server + ['HTTP_X_PAYMENT' => self::validHeader()], function (string $n, string $v) use (&$headers): void {
            $headers[$n] = $v;
        });
        $this->assertSame('txhash', $settlement['transaction']);
        $this->assertTrue(Payment::decodeHeader($headers['X-PAYMENT-RESPONSE'])['success']);
        $this->assertCount(1, $state->settled);
        $this->assertStringContainsString('"payTo":"' . self::$v['payee'] . '"', $state->settled[0]);
        $this->assertSame(1, $state->infoHits); // the network was asked for once

        // A garbage header is refused without bothering the facilitator.
        $this->assertNull($paywall->guard('0.05', null, $send, $server + ['HTTP_X_PAYMENT' => '%%%']));
        $this->assertSame(402, $sent['status']);
        $this->assertCount(1, $state->settled);
    }

    public function testPaywallRefusals(): void
    {
        $cases = [
            ['{"errorReason":"OverBudget"}', 200, 'OverBudget'],
            ['{}', 200, 'Payment was not accepted'],
            ['"not an object"', 200, 'unreadable'],
            ['{}', 500, 'Facilitator 500'],
        ];
        foreach ($cases as [$answer, $status, $reason]) {
            [$paywall, , $state] = $this->paywall(fn (): HttpResponse => json($status, $answer));
            $result = $paywall->handle('0.05', 'https://x.test/a', self::validHeader());
            $this->assertFalse($result['paid']);
            $this->assertSame(402, $result['status']);
            $this->assertStringContainsString($reason, $result['body']['error'], $answer);
            $this->assertSame(0, $state->infoHits); // the network was given, so not asked for
        }

        // A facilitator that is down.
        $down = new Paywall(payTo: self::$v['payee'], facilitator: 'https://down.test/v1/x402', network: 'stellar-testnet', asset: self::$v['token'], http: new FakeHttp());
        $this->assertStringContainsString('Facilitator unreachable', $down->handle('0.05', 'https://x.test/a', self::validHeader())['body']['error']);

        // Without the network given, a facilitator that can't say makes the paywall unavailable, not open.
        $blind = new Paywall(payTo: self::$v['payee'], facilitator: 'https://down.test/v1/x402', http: new FakeHttp());
        $answered = [];
        $this->assertNull($blind->guard('1', null, function (int $status) use (&$answered): void {
            $answered[] = $status;
        }, ['HTTP_HOST' => 'x.test', 'REQUEST_URI' => '/']));
        $this->assertSame([503], $answered);
        $this->expectException(OryneException::class);
        $blind->handle('1', 'https://x.test/a', null);
    }

    public function testPaywallPricingAndUrls(): void
    {
        $paywall = new Paywall(payTo: self::$v['payee'], facilitator: 'http://x.test/v1/x402', network: 'stellar-testnet', asset: self::$v['token'], decimals: 6, http: new FakeHttp());
        $this->assertSame('1500000', $paywall->requirements('1.5', 'https://x.test/a')['maxAmountRequired']);
        $this->assertSame('https://shop.example.com/a?b=1', Paywall::resourceUrl(['HTTP_HOST' => 'shop.example.com', 'REQUEST_URI' => '/a?b=1', 'HTTP_X_FORWARDED_PROTO' => 'https, http']));
        $this->assertSame('http://localhost/', Paywall::resourceUrl([]));
        $this->expectException(\InvalidArgumentException::class);
        new Paywall(payTo: '', facilitator: '');
    }
}
