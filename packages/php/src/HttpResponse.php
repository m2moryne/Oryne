<?php

declare(strict_types=1);

namespace Oryne;

/** What an HttpClient returns. */
final class HttpResponse
{
    /**
     * @param array<string, string> $headers header names in lower case
     * @param string                $url     the address that answered, after any redirects
     */
    public function __construct(
        public readonly int $status,
        public readonly string $body,
        public readonly array $headers = [],
        public readonly string $url = '',
    ) {
    }

    public function header(string $name): ?string
    {
        return $this->headers[strtolower($name)] ?? null;
    }

    /** @return array<string, mixed>|null the body as a JSON object, or null if it isn't one */
    public function json(): ?array
    {
        $data = json_decode($this->body, true);
        return is_array($data) ? $data : null;
    }
}
