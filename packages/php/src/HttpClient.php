<?php

declare(strict_types=1);

namespace Oryne;

/** How this library talks HTTP. The default uses cURL; pass your own to use another client or to test. */
interface HttpClient
{
    /**
     * @param array<string, string> $headers
     *
     * @throws OryneException when the request can't be made at all (not for an error status)
     */
    public function send(string $method, string $url, array $headers = [], ?string $body = null): HttpResponse;
}
