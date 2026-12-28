<?php

declare(strict_types=1);

namespace Oryne\Tests;

use Oryne\Agent;
use Oryne\Connect;
use Oryne\ConnectException;
use Oryne\ContractErrors;
use Oryne\Keypair;
use Oryne\OryneException;
use Oryne\Payment;
use Oryne\StateMismatchException;
use Oryne\StellarException;
use Oryne\Strkey;
use Oryne\Units;
use Oryne\Xdr;
use PHPUnit\Framework\TestCase;

/**
 * Checks this library against vectors made by the reference SDK (packages/fixtures/conformance.json).
 * Every Oryne SDK passes the same ones.
 */
final class ConformanceTest extends TestCase
{
    /** @var array<string, mixed> */
    private static array $v;

    public static function setUpBeforeClass(): void
    {
        $raw = file_get_contents(__DIR__ . '/../../fixtures/conformance.json');
        self::$v = json_decode((string) $raw, true, 512, JSON_THROW_ON_ERROR);
    }

    private function agent(): Keypair
    {
        return Keypair::fromSecret(self::$v['agentSecret']);
    }

    public function testUnits(): void
    {
        foreach (self::$v['units']['valid'] as [$amount, $units]) {
            $this->assertSame((int) $units, Units::toBaseUnits($amount), $amount);
        }
        foreach (self::$v['units']['invalid'] as $bad) {
            try {
                Units::toBaseUnits($bad);
                $this->fail("\"{$bad}\" should be refused");
            } catch (\InvalidArgumentException) {
                $this->addToAssertionCount(1);
            }
        }
        foreach (self::$v['units']['format'] as [$units, $text]) {
            $this->assertSame($text, Units::fromBaseUnits((int) $units));
        }
        foreach (self::$v['units']['decimals6'] as [$amount, $units]) {
            $this->assertSame((int) $units, Units::toBaseUnits($amount, 6));
        }
        $this->assertSame('-0.008', Units::fromBaseUnits(-80000));
        $this->assertSame('922337203685.4775807', Units::fromBaseUnits(PHP_INT_MAX));
        $this->expectException(\InvalidArgumentException::class);
        Units::toBaseUnits('99999999999999999999');
    }

    public function testKeys(): void
    {
        $k = $this->agent();
        $this->assertSame(self::$v['agentPublicKey'], $k->publicKey());
        $this->assertSame(self::$v['agentPublicKeyHex'], bin2hex($k->rawPublicKey()));
        $this->assertSame(self::$v['agentSecret'], $k->secret());
        $wallet = Strkey::parseAddress(self::$v['wallet']);
        $this->assertTrue($wallet['contract']);
        $this->assertSame(self::$v['walletHex'], bin2hex($wallet['key']));
        $this->assertSame(self::$v['wallet'], Strkey::encode(Strkey::CONTRACT, $wallet['key']));
        $text = self::$v['wallet'];
        foreach (['', 'G', substr($text, 0, -1) . 'A', 'not a key', self::$v['agentSecret']] as $bad) {
            $this->assertFalse(Strkey::isAddress($bad), "\"{$bad}\" is not an address");
        }
        $this->assertTrue(Strkey::isAddress(self::$v['payee']));
        $this->assertNotSame(Keypair::random()->secret(), Keypair::random()->secret());
        $this->assertStringNotContainsString(self::$v['agentSecret'], print_r($k, true)); // a secret never lands in a log
        $this->expectException(\InvalidArgumentException::class);
        Keypair::fromSecret(self::$v['agentPublicKey']);
    }

    public function testContractErrorNames(): void
    {
        foreach (self::$v['contractErrors'] as $case) {
            $this->assertSame($case['name'], ContractErrors::name($case['message']), $case['message']);
        }
        $this->assertSame(
            'Simulation failed: OverBudget',
            (new StellarException('Simulation failed', 'HostError: Error(Contract, #8)'))->getMessage(),
        );
    }

    public function testAgentSignatureScVal(): void
    {
        $c = self::$v['agentSignatureScval'];
        $xdr = Xdr::agentSignatureScVal(hex2bin($c['publicKeyHex']), hex2bin($c['signatureHex']));
        $this->assertSame($c['xdr'], base64_encode($xdr));
    }

    public function testTransferTransaction(): void
    {
        foreach (self::$v['transferTx'] as $c) {
            $got = Xdr::transferTransaction(self::$v['source'], $c['sequence'], self::$v['token'], self::$v['wallet'], self::$v['payee'], $c['amount'], $c['maxTime']);
            $this->assertSame($c['xdr'], $got, 'sequence ' . $c['sequence']);
        }
    }

    public function testSignAuthEntry(): void
    {
        foreach (self::$v['signEntry'] as $c) {
            $got = Xdr::signAuthEntry($c['unsigned'], $this->agent(), $c['validUntil'], self::$v['passphrase']);
            $this->assertSame($c['signed'], $got, $c['name']);
            try {
                Xdr::signAuthEntry($c['signed'], $this->agent(), $c['validUntil'], self::$v['passphrase']);
                $this->fail('an already signed entry was signed again');
            } catch (\InvalidArgumentException) {
                $this->addToAssertionCount(1);
            }
        }
        $this->expectException(\InvalidArgumentException::class);
        Xdr::signAuthEntry('not base64!', $this->agent(), 1, self::$v['passphrase']);
    }

    public function testAccountSequence(): void
    {
        $entry = self::$v['accountEntry'];
        $this->assertSame($entry['sequence'], Xdr::accountSequence($entry['xdr']));
        $this->assertNotSame('', Xdr::accountLedgerKey(self::$v['source']));
        $this->expectException(\InvalidArgumentException::class);
        Xdr::accountSequence('AAAA');
    }

    public function testApiAuthHeader(): void
    {
        $c = self::$v['apiAuth'];
        $this->assertSame($c['header'], Agent::apiAuthHeader($this->agent(), $c['method'], $c['pathname'], $c['timestamp']));
    }

    public function testHeaders(): void
    {
        $h = self::$v['headers'];
        $this->assertSame($h['object'], Payment::decodeHeader($h['base64']));
        $this->assertSame($h['object'], Payment::decodeHeader(Payment::encodeHeader($h['object'])));
        $this->expectException(\InvalidArgumentException::class);
        Payment::decodeHeader('%%%');
    }

    public function testConnectUrl(): void
    {
        $c = self::$v['connect'];
        $o = $c['options'];
        $connection = Connect::connectWithOryne(
            clientId: $o['clientId'],
            redirectUri: $o['redirectUri'],
            perTx: $o['perTx'],
            budget: $o['budget'],
            windowDays: $o['windowDays'],
            payees: $o['payees'],
            expiresAt: $o['expiresAt'],
            name: $o['name'],
            state: $o['state'],
            secret: $c['secret'],
            dashboardUrl: $o['dashboardUrl'],
        );
        $parts = parse_url($connection['url']);
        $this->assertSame($c['origin'], $parts['scheme'] . '://' . $parts['host']);
        $this->assertSame($c['path'], $parts['path']);
        parse_str($parts['query'], $query);
        $this->assertEquals($c['query'], $query);
        $this->assertSame($c['publicKey'], $connection['publicKey']);
        $this->assertSame($o['state'], $connection['state']);
        $this->assertSame($c['secret'], $connection['secret']);
    }

    public function testConnectValidation(): void
    {
        $base = ['clientId' => 'app_1', 'redirectUri' => 'https://example.com/cb', 'perTx' => '2', 'budget' => '50'];
        $defaults = Connect::connectWithOryne(...$base);
        $this->assertSame(32, strlen($defaults['state']));
        $this->assertStringStartsWith('S', $defaults['secret']);
        $this->assertNotSame($defaults['secret'], Connect::connectWithOryne(...$base)['secret']);
        foreach ([['perTx' => '0'], ['perTx' => '60'], ['budget' => 'lots'], ['clientId' => ''], ['redirectUri' => ''], ['windowDays' => -1]] as $change) {
            try {
                Connect::connectWithOryne(...array_merge($base, $change));
                $this->fail('accepted ' . json_encode($change));
            } catch (\InvalidArgumentException) {
                $this->addToAssertionCount(1);
            }
        }
    }

    public function testConnectCallbacks(): void
    {
        foreach (self::$v['connect']['callbacks'] as $cb) {
            if (($cb['result'] ?? null) !== null) {
                $this->assertSame($cb['result'], Connect::parseConnectCallback($cb['url'], $cb['state']));
            } elseif (($cb['error'] ?? '') === 'state_mismatch') {
                $this->expectStateMismatch($cb['url'], $cb['state']);
            } else {
                try {
                    Connect::parseConnectCallback($cb['url'], $cb['state']);
                    $this->fail('expected ' . $cb['error']);
                } catch (ConnectException $e) {
                    $this->assertSame($cb['error'], $e->errorCode);
                }
            }
        }
        $this->expectStateMismatch(self::$v['connect']['callbacks'][0]['url'], '');
    }

    private function expectStateMismatch(string $url, string $state): void
    {
        try {
            Connect::parseConnectCallback($url, $state);
            $this->fail('a wrong state was accepted');
        } catch (StateMismatchException) {
            $this->addToAssertionCount(1);
        }
    }

    public function testCompleteConnection(): void
    {
        $c = self::$v['connect'];
        $cb = $c['callbacks'][0];
        $connected = Connect::completeConnection($cb['url'], $cb['state'], $c['secret'], 'https://api.example.test');
        $this->assertSame(self::$v['wallet'], $connected->wallet);
        $this->assertSame(self::$v['agentPublicKey'], $connected->publicKey());
        $this->expectException(OryneException::class);
        Connect::completeConnection($cb['url'], $cb['state'], Keypair::random()->secret());
    }
}
