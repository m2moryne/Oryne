<?php

declare(strict_types=1);

namespace Oryne;

/** An ed25519 signing key in Stellar's format. */
final class Keypair
{
    private function __construct(
        private readonly string $seed,
        private readonly string $secretKey,
        private readonly string $publicKey,
    ) {
    }

    /** Reads a secret key (S...). */
    public static function fromSecret(string $secret): self
    {
        try {
            return self::fromSeed(Strkey::decode($secret, Strkey::SEED));
        } catch (\InvalidArgumentException) {
            throw new \InvalidArgumentException('Not a valid Stellar secret key (S...)');
        }
    }

    /** Makes a new key. */
    public static function random(): self
    {
        return self::fromSeed(random_bytes(SODIUM_CRYPTO_SIGN_SEEDBYTES));
    }

    private static function fromSeed(string $seed): self
    {
        $pair = sodium_crypto_sign_seed_keypair($seed);
        return new self($seed, sodium_crypto_sign_secretkey($pair), sodium_crypto_sign_publickey($pair));
    }

    /** The G... address. */
    public function publicKey(): string
    {
        return Strkey::encode(Strkey::ACCOUNT, $this->publicKey);
    }

    /** The S... secret key. Keep it out of logs. */
    public function secret(): string
    {
        return Strkey::encode(Strkey::SEED, $this->seed);
    }

    /** @internal */
    public function rawPublicKey(): string
    {
        return $this->publicKey;
    }

    /** @internal */
    public function sign(string $message): string
    {
        return sodium_crypto_sign_detached($message, $this->secretKey);
    }

    public function __debugInfo(): array
    {
        return ['publicKey' => $this->publicKey()]; // never the secret
    }
}
