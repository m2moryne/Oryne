<?php

declare(strict_types=1);

namespace Oryne;

/**
 * Who the agent may pay. The wallet contract is the hard limit and refuses anything outside the
 * mandate; these checks sit in front of it and decide whether the agent should agree to a 402 at all.
 */
final class PayeeRule
{
    /** @param list<string> $addresses */
    private function __construct(private readonly bool $directory, private readonly array $addresses)
    {
    }

    /** Whoever the service names. The wallet's on-chain payee list still applies. */
    public static function any(): self
    {
        return new self(false, []);
    }

    /** Only services listed in the Oryne directory, and only at the address their listing gives for that host. */
    public static function directory(): self
    {
        return new self(true, []);
    }

    /** Only these Stellar addresses. */
    public static function only(string ...$addresses): self
    {
        return new self(false, array_values($addresses));
    }

    private static function short(string $address): string
    {
        return strlen($address) <= 8 ? $address : substr($address, 0, 4) . '…' . substr($address, -4);
    }

    /** https://api.example.com:8443/x?y becomes https://api.example.com:8443; null if it is not a web address. */
    public static function originOf(string $url): ?string
    {
        $parts = parse_url($url);
        if ($parts === false || empty($parts['scheme']) || empty($parts['host'])) {
            return null;
        }
        $host = str_contains($parts['host'], ':') && !str_starts_with($parts['host'], '[') ? '[' . $parts['host'] . ']' : $parts['host'];
        $port = $parts['port'] ?? null;
        $standard = $port === null || ($parts['scheme'] === 'https' && $port === 443) || ($parts['scheme'] === 'http' && $port === 80);
        return $parts['scheme'] . '://' . $host . ($standard ? '' : ':' . $port);
    }

    /**
     * Why the agent should not pay $payTo for $url, or null if it may.
     *
     * @param callable(string): list<array{url: string, payTo: string}> $lookup the directory's listings for an origin
     *
     * @internal
     */
    public function refusal(string $url, string $payTo, callable $lookup): ?string
    {
        if ($this->directory) {
            $origin = self::originOf($url);
            if ($origin === null) {
                return "Can't tell which service {$url} is";
            }
            try {
                $all = $lookup($origin);
            } catch (\Throwable $e) {
                return 'Could not check the Oryne directory: ' . $e->getMessage();
            }
            $host = substr($origin, strpos($origin, '://') + 3);
            $listed = [];
            foreach ($all as $listing) {
                if (self::originOf((string) ($listing['url'] ?? '')) !== $origin) {
                    continue;
                }
                if (($listing['payTo'] ?? null) === $payTo) {
                    return null;
                }
                $listed[] = self::short((string) ($listing['payTo'] ?? ''));
            }
            if ($listed === []) {
                return "{$host} is not listed in the Oryne directory";
            }
            return "{$host} asks to be paid at " . self::short($payTo) . ', but its directory listing pays ' . implode(', ', $listed);
        }
        if ($this->addresses === [] || in_array($payTo, $this->addresses, true)) {
            return null;
        }
        return 'Payee ' . self::short($payTo) . " is not in this agent's allowed payees";
    }
}
