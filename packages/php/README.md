# Oryne for PHP

Give an AI agent a wallet it can spend from, with limits it cannot break. Pay for services that charge
agents (x402), let your users connect their own wallets, or charge agents for your own API.

```sh
composer require oryne/oryne:0.1.0-beta.1
```

PHP 8.1 or later with the `curl`, `json` and `sodium` extensions (all standard). **No Composer dependencies.**

## Pay: an agent that buys things

Connect an agent in the [Oryne dashboard](https://pay.oryne.org/app); you get its secret key once.

```php
use Oryne\Agent;
use Oryne\PaymentRefusedException;

$agent = new Agent(secret: getenv('ORYNE_AGENT_SECRET'));

try {
    // When a service answers 402 Payment Required, the agent pays from its wallet, inside the
    // mandate its owner set, and retries.
    $response = $agent->get('https://demo.oryne.org/quote');
    echo $response->body;
} catch (PaymentRefusedException $e) {
    echo 'not paid: ' . $e->reason; // e.g. OverBudget. Nothing moved.
}
```

`$agent->fetch($url, 'POST', ['content-type' => 'application/json'], $body)` works for any request.

### Check a payment before signing

```php
use Oryne\PayeeRule;

$agent = new Agent(
    secret: $secret,
    maxPerRequest: '1',                    // never pay more than 1 USDC for one request
    payees: PayeeRule::directory(),        // only services in the Oryne directory, at their listed address
    beforePay: fn (array $p) => str_ends_with($p['url'], '/expensive') ? 'not that one' : null, // null pays; a reason refuses
    onPayment: fn (array $e) => error_log($e['type'] . ' ' . $e['amount']),
);
```

Per request: `$agent->fetch($url, maxPrice: '0.10')`. The wallet's on-chain mandate is the hard limit and applies on
top of all of these.

### Ask the owner when the mandate says no

```php
$pending = $agent->requestApproval($payee, '5', 'Q3 report');
$decided = $agent->waitForApproval($pending['id'], timeoutSeconds: 600);
```

## Connect: let your users pay from their own wallets

Register your app under **Apps** in the [developer console](https://pay.oryne.org/app/developers/apps) to get a client ID.

```php
use Oryne\Connect;
use Oryne\ConnectException;

// 1. A user taps "Connect Oryne": make a key for them and send them to $c['url'].
$c = Connect::connectWithOryne(
    clientId: 'app_…',
    redirectUri: 'https://yourapp.com/oryne/callback', // registered for the app
    perTx: '2',   // most per payment, USDC
    budget: '50', // most per period
);
// Keep $c['secret'] and $c['state'] for this user in your database. Redirect them to $c['url'].

// 2. They approve and come back to your redirect address. Finish, then pay as usual.
try {
    $connected = Connect::completeConnection($callbackUrl, $c['state'], $c['secret']);
    $response = $connected->get('https://paid.example.com/data');
} catch (ConnectException $e) {
    // $e->errorCode === 'access_denied' if they said no
}
```

The user sees your app's name and the exact limits and signs them onto their wallet with their passkey. The
contract enforces them, so your app can't spend more even if it is compromised.

## Get paid: charge agents for your API

```php
use Oryne\Paywall;

$paywall = new Paywall(
    payTo: 'G…your Stellar address', // needs a trustline to the USDC the facilitator uses
    facilitator: 'https://testnet-apiv1.oryne.org/v1/x402',
);

// Plain PHP: answers 402 itself when the request hasn't paid.
$payment = $paywall->guard('0.05', 'Search results');
if ($payment === null) {
    exit;
}
echo json_encode(['results' => [], 'paidIn' => $payment['transaction']]);
```

In Laravel, Symfony, Slim and the rest, ask what the request owes and send the answer yourself:

```php
$result = $paywall->handle('0.05', $request->fullUrl(), $request->header('X-PAYMENT'), 'Search results');
if (!$result['paid']) {
    return response()->json($result['body'], $result['status'])
        ->header('X-PAYMENT-RESPONSE', $result['receipt'] ?? '');
}
```

Unpaid requests get `402 Payment Required` with what to pay. Paid ones are settled through the facilitator before
your code runs, in about 5 seconds, and the receipt goes back in `X-PAYMENT-RESPONSE`. Payments are final: no
chargebacks. Any [x402](https://x402.org) client can pay you.

## How it is built

The library signs Soroban authorization entries itself, with a small hand-written slice of Stellar XDR, so it needs
no Stellar SDK. Every byte it produces is checked against test vectors made by the reference SDK
([`packages/fixtures`](../fixtures)), and the same vectors check the other languages. Pass your own `HttpClient`
(a one-method interface) to use Guzzle or another client.

```sh
composer install && vendor/bin/phpunit
```

## Links

[Oryne](https://pay.oryne.org) · [Docs](https://pay.oryne.org/docs) · [Source](https://github.com/m2moryne/Oryne) · MIT
