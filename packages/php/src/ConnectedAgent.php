<?php

declare(strict_types=1);

namespace Oryne;

/** An Agent connected to a user's wallet. */
final class ConnectedAgent
{
    public function __construct(public readonly Agent $agent, public readonly string $wallet)
    {
    }

    /** @param array<string, string> $headers */
    public function get(string $url, array $headers = []): HttpResponse
    {
        return $this->agent->get($url, $headers);
    }

    /** @param array<string, string> $headers */
    public function fetch(string $url, string $method = 'GET', array $headers = [], ?string $body = null, ?string $maxPrice = null): HttpResponse
    {
        return $this->agent->fetch($url, $method, $headers, $body, $maxPrice);
    }

    public function publicKey(): string
    {
        return $this->agent->publicKey();
    }
}
