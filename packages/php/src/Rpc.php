<?php

declare(strict_types=1);

namespace Oryne;

/**
 * Soroban RPC (JSON-RPC over HTTP): just what paying needs.
 *
 * @internal
 */
final class Rpc
{
    public function __construct(private readonly string $url, private readonly HttpClient $http)
    {
    }

    /**
     * @param array<string, mixed> $params
     *
     * @return array<string, mixed>
     */
    private function call(string $method, array $params): array
    {
        $body = json_encode(['jsonrpc' => '2.0', 'id' => 1, 'method' => $method, 'params' => (object) $params], JSON_THROW_ON_ERROR);
        try {
            $response = $this->http->send('POST', $this->url, ['content-type' => 'application/json'], $body);
        } catch (OryneException $e) {
            throw new OryneException('Stellar RPC unreachable: ' . $e->getMessage(), 0, $e);
        }
        $parsed = $response->json();
        if ($parsed === null) {
            throw new OryneException("Stellar RPC answered {$response->status} with something that is not JSON");
        }
        if (isset($parsed['error'])) {
            $error = $parsed['error'];
            throw new OryneException('Stellar RPC: ' . (is_array($error) ? (string) ($error['message'] ?? 'error') : (string) $error));
        }
        return is_array($parsed['result'] ?? null) ? $parsed['result'] : [];
    }

    public function latestLedger(): int
    {
        return (int) ($this->call('getLatestLedger', [])['sequence'] ?? 0);
    }

    public function accountSequence(string $account): int
    {
        $result = $this->call('getLedgerEntries', ['keys' => [Xdr::accountLedgerKey($account)]]);
        $entries = $result['entries'] ?? [];
        if (!is_array($entries) || $entries === []) {
            throw new OryneException("The simulation account {$account} does not exist on this network");
        }
        return Xdr::accountSequence((string) ($entries[0]['xdr'] ?? ''));
    }

    /** @return list<string> the authorization entries the transaction needs signed */
    public function simulate(string $transaction): array
    {
        $result = $this->call('simulateTransaction', ['transaction' => $transaction]);
        $error = $result['error'] ?? '';
        if (is_string($error) && $error !== '') {
            throw new StellarException('Simulation failed', $error);
        }
        $entries = [];
        foreach ($result['results'] ?? [] as $item) {
            foreach ($item['auth'] ?? [] as $auth) {
                $entries[] = (string) $auth;
            }
        }
        return $entries;
    }
}
