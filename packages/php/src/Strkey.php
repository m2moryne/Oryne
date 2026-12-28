<?php

declare(strict_types=1);

namespace Oryne;

/**
 * Stellar's string keys: a version byte, the payload and a CRC16 checksum, in base32.
 *
 * @internal
 */
final class Strkey
{
    public const ACCOUNT = 6 << 3; // G...
    public const SEED = 18 << 3; // S...
    public const CONTRACT = 2 << 3; // C...

    private const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

    private static function crc16(string $data): int
    {
        $crc = 0;
        foreach (str_split($data) as $char) {
            $crc ^= ord($char) << 8;
            for ($i = 0; $i < 8; $i++) {
                $crc = ($crc & 0x8000) ? (($crc << 1) ^ 0x1021) & 0xFFFF : ($crc << 1) & 0xFFFF;
            }
        }
        return $crc;
    }

    public static function encode(int $version, string $payload): string
    {
        $raw = chr($version) . $payload;
        $sum = self::crc16($raw);
        return self::base32Encode($raw . chr($sum & 0xFF) . chr($sum >> 8)); // little endian checksum
    }

    public static function decode(string $text, int $version): string
    {
        $raw = self::base32Decode($text);
        if ($raw === null || strlen($raw) !== 35 || ord($raw[0]) !== $version) {
            throw new \InvalidArgumentException('Not a valid Stellar key: "' . self::abbreviate($text) . '"');
        }
        $sum = self::crc16(substr($raw, 0, 33));
        if (ord($raw[33]) !== ($sum & 0xFF) || ord($raw[34]) !== $sum >> 8) {
            throw new \InvalidArgumentException('Not a valid Stellar key (bad checksum): "' . self::abbreviate($text) . '"');
        }
        return substr($raw, 1, 32);
    }

    /** @return array{contract: bool, key: string} */
    public static function parseAddress(string $text): array
    {
        if (str_starts_with($text, 'C')) {
            return ['contract' => true, 'key' => self::decode($text, self::CONTRACT)];
        }
        return ['contract' => false, 'key' => self::decode($text, self::ACCOUNT)];
    }

    public static function isAddress(string $text): bool
    {
        try {
            self::parseAddress($text);
            return true;
        } catch (\InvalidArgumentException) {
            return false;
        }
    }

    private static function abbreviate(string $text): string
    {
        return strlen($text) > 12 ? substr($text, 0, 6) . '…' : $text;
    }

    private static function base32Encode(string $data): string
    {
        $out = '';
        $buffer = 0;
        $bits = 0;
        foreach (str_split($data) as $char) {
            $buffer = (($buffer << 8) | ord($char)) & 0xFFFFFFFF;
            $bits += 8;
            while ($bits >= 5) {
                $out .= self::ALPHABET[($buffer >> ($bits - 5)) & 31];
                $bits -= 5;
            }
        }
        if ($bits > 0) {
            $out .= self::ALPHABET[($buffer << (5 - $bits)) & 31];
        }
        return $out;
    }

    private static function base32Decode(string $text): ?string
    {
        $out = '';
        $buffer = 0;
        $bits = 0;
        foreach (str_split($text) as $char) {
            $value = strpos(self::ALPHABET, $char);
            if ($value === false) {
                return null;
            }
            $buffer = (($buffer << 5) | $value) & 0xFFFFFFFF;
            $bits += 5;
            if ($bits >= 8) {
                $out .= chr(($buffer >> ($bits - 8)) & 0xFF);
                $bits -= 8;
            }
        }
        return $out;
    }
}
