<?php

declare(strict_types=1);

namespace Oryne;

/**
 * "Connect with Oryne", for apps. Your app makes an agent key of its own and sends the user to Oryne
 * to approve it with limits. The user signs it onto their wallet; the contract enforces the limits.
 * You never see their money or their keys, and they can pause or remove your app at any time.
 *
 *     $c = Connect::connectWithOryne(clientId: $id, redirectUri: $cb, perTx: '2', budget: '50');
 *     // store $c['secret'] and $c['state'] for this user, then redirect them to $c['url']
 *     // ...they approve, and Oryne sends them to $cb
 *     $agent = Connect::completeConnection($callbackUrl, $c['state'], $c['secret']);
 *     $agent->get('https://paid.example.com/data');
 */
final class Connect
{
    /** Where users approve connections. */
    public const DEFAULT_DASHBOARD_URL = 'https://pay.oryne.org';

    private static function positive(string $value, string $field): string
    {
        $text = trim($value);
        try {
            if (Units::toBaseUnits($text) <= 0) {
                throw new \InvalidArgumentException();
            }
        } catch (\InvalidArgumentException) {
            throw new \InvalidArgumentException("{$field} must be a positive amount like \"2\" or \"0.5\"");
        }
        return $text;
    }

    /**
     * Starts a connection: makes the agent key and the address to send the user to.
     *
     * @param string       $clientId    your app's client ID, from the developer console under Apps
     * @param string       $redirectUri where Oryne sends the user afterwards; one of the addresses registered for the app
     * @param string       $perTx       the most the app can pay in one payment, in USDC
     * @param string       $budget      the most the app can pay per period, in USDC
     * @param float|int    $windowDays  the period for the budget, in days
     * @param list<string> $payees      the Stellar addresses the app may pay; empty allows any service
     * @param int          $expiresAt   Unix time (seconds) when the connection stops working; 0 for no end date
     * @param string|null  $name        what to call this connection in the user's dashboard; defaults to your app's name
     * @param string|null  $state       an unguessable value you keep per user and check on return; made for you if null
     * @param string|null  $secret      reuse a key you already made, instead of a new one
     *
     * @return array{url: string, secret: string, publicKey: string, state: string}
     */
    public static function connectWithOryne(
        string $clientId,
        string $redirectUri,
        string $perTx,
        string $budget,
        float|int $windowDays = 30,
        array $payees = [],
        int $expiresAt = 0,
        ?string $name = null,
        ?string $state = null,
        ?string $secret = null,
        string $dashboardUrl = self::DEFAULT_DASHBOARD_URL,
    ): array {
        if ($clientId === '') {
            throw new \InvalidArgumentException('clientId is required');
        }
        if ($redirectUri === '') {
            throw new \InvalidArgumentException('redirectUri is required');
        }
        $perTx = self::positive($perTx, 'perTx');
        $budget = self::positive($budget, 'budget');
        if (Units::toBaseUnits($perTx) > Units::toBaseUnits($budget)) {
            throw new \InvalidArgumentException('perTx cannot exceed budget');
        }
        if ($windowDays <= 0) {
            throw new \InvalidArgumentException('windowDays must be positive');
        }
        $key = $secret !== null ? Keypair::fromSecret($secret) : Keypair::random();
        $state = $state !== null && $state !== '' ? $state : bin2hex(random_bytes(16));

        $query = [
            'client_id' => $clientId,
            'redirect_uri' => $redirectUri,
            'agent' => $key->publicKey(),
            'per_tx' => $perTx,
            'budget' => $budget,
            'window_days' => (string) $windowDays,
        ];
        if ($payees !== []) {
            $query['payees'] = implode(',', $payees);
        }
        if ($expiresAt > 0) {
            $query['expires'] = (string) $expiresAt;
        }
        if ($name !== null && $name !== '') {
            $query['name'] = $name;
        }
        $query['state'] = $state;

        $parts = parse_url($dashboardUrl);
        $origin = ($parts['scheme'] ?? 'https') . '://' . ($parts['host'] ?? '') . (isset($parts['port']) ? ':' . $parts['port'] : '');
        return [
            'url' => $origin . '/app/connect?' . http_build_query($query, '', '&', PHP_QUERY_RFC3986),
            'secret' => $key->secret(),
            'publicKey' => $key->publicKey(),
            'state' => $state,
        ];
    }

    /**
     * Reads the address the user was sent back to.
     *
     * @throws ConnectException       if they declined
     * @throws StateMismatchException if $expectedState is not what came back, which means the request
     *                                didn't start from your app
     *
     * @return array{wallet: string, agent: string, tx: ?string}
     */
    public static function parseConnectCallback(string $callbackUrl, string $expectedState): array
    {
        parse_str((string) parse_url($callbackUrl, PHP_URL_QUERY), $params);
        $got = (string) ($params['state'] ?? '');
        if ($expectedState === '' || !hash_equals($expectedState, $got)) {
            throw new StateMismatchException();
        }
        $error = (string) ($params['error'] ?? '');
        if ($error !== '') {
            throw new ConnectException($error);
        }
        $wallet = (string) ($params['wallet'] ?? '');
        $agent = (string) ($params['agent'] ?? '');
        if ($wallet === '' || $agent === '') {
            throw new ConnectException('invalid_response');
        }
        $tx = (string) ($params['tx'] ?? '');
        return ['wallet' => $wallet, 'agent' => $agent, 'tx' => $tx === '' ? null : $tx];
    }

    /**
     * Finishes a connection and returns an agent that pays from the user's wallet, inside the limits
     * they approved. $secret must be the one from connectWithOryne for this user.
     */
    public static function completeConnection(string $callbackUrl, string $state, string $secret, ?string $apiUrl = null, ?HttpClient $http = null): ConnectedAgent
    {
        $result = self::parseConnectCallback($callbackUrl, $state);
        $agent = new Agent(secret: $secret, apiUrl: $apiUrl, http: $http);
        if ($agent->publicKey() !== $result['agent']) {
            throw new OryneException('The secret does not belong to the connected agent');
        }
        return new ConnectedAgent($agent, $result['wallet']);
    }
}
