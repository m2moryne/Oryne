"""Writes conformance.json: test vectors every Oryne SDK must reproduce exactly.

The Python SDK is the reference (it uses the official stellar-sdk), and the
other languages implement the same small slice of Stellar XDR by hand, so each
one's tests check their bytes against these vectors. Regenerate after changing
the reference:

    PYTHONPATH=../python/src python generate.py

ed25519 signatures are deterministic, so signed outputs are stable.
"""

from __future__ import annotations

import base64
import json
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from stellar_sdk import Account, Keypair, StrKey, TransactionBuilder, scval
from stellar_sdk import xdr as x
from stellar_sdk.auth import authorization_payload_hash, authorize_entry
from stellar_sdk.address import Address

from oryne import connect_with_oryne, contract_error_name, from_base_units, to_base_units
from oryne.payment import agent_signature_scval

PASSPHRASE = "Test SDF Network ; September 2015"
AGENT_SECRET = "SBZVMB74Z76QZ3ZOY7UTDFYKMEGKW5XFJEB6PFKBF4UYSSWHG4EDH7PY"  # a published test seed, holds nothing
agent = Keypair.from_secret(AGENT_SECRET)
WALLET = StrKey.encode_contract(bytes(range(1, 33)))
TOKEN = StrKey.encode_contract(bytes(range(101, 133)))
PAYEE = Keypair.from_raw_ed25519_seed(bytes(range(40, 72))).public_key
SOURCE = Keypair.from_raw_ed25519_seed(bytes(range(80, 112))).public_key


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


def invocation(amount: int) -> x.SorobanAuthorizedInvocation:
    return x.SorobanAuthorizedInvocation(
        function=x.SorobanAuthorizedFunction(
            type=x.SorobanAuthorizedFunctionType.SOROBAN_AUTHORIZED_FUNCTION_TYPE_CONTRACT_FN,
            contract_fn=x.InvokeContractArgs(
                contract_address=Address(TOKEN).to_xdr_sc_address(),
                function_name=x.SCSymbol(b"transfer"),
                args=[scval.to_address(WALLET), scval.to_address(PAYEE), scval.to_int128(amount)],
            ),
        ),
        sub_invocations=[],
    )


def unsigned_entry(kind: x.SorobanCredentialsType, nonce: int, amount: int) -> x.SorobanAuthorizationEntry:
    credentials = x.SorobanAddressCredentials(
        address=Address(WALLET).to_xdr_sc_address(),
        nonce=x.Int64(nonce),
        signature_expiration_ledger=x.Uint32(0),
        signature=x.SCVal(type=x.SCValType.SCV_VOID),
    )
    if kind == x.SorobanCredentialsType.SOROBAN_CREDENTIALS_ADDRESS:
        creds = x.SorobanCredentials(type=kind, address=credentials)
    else:
        creds = x.SorobanCredentials(type=kind, address_v2=credentials)
    return x.SorobanAuthorizationEntry(credentials=creds, root_invocation=invocation(amount))


def sign_case(name: str, kind: x.SorobanCredentialsType, nonce: int, amount: int, valid_until: int) -> dict:
    entry = unsigned_entry(kind, nonce, amount)

    def signer(preimage: x.HashIDPreimage) -> x.SCVal:
        return agent_signature_scval(agent.raw_public_key(), agent.sign(authorization_payload_hash(preimage)))

    signed = authorize_entry(entry, signer, valid_until, PASSPHRASE)
    return {
        "name": name,
        "unsigned": entry.to_xdr(),
        "validUntil": valid_until,
        "signed": signed.to_xdr(),
    }


def transfer_tx(sequence: int, amount: int, max_time: int) -> str:
    source = Account(SOURCE, sequence)
    tx = (
        TransactionBuilder(source, PASSPHRASE, base_fee=100)
        .append_invoke_contract_function_op(
            contract_id=TOKEN,
            function_name="transfer",
            parameters=[scval.to_address(WALLET), scval.to_address(PAYEE), scval.to_int128(amount)],
        )
        .add_time_bounds(0, max_time)
        .build()
    )
    return tx.to_xdr()


def error_cases() -> list[dict]:
    token_error = (
        f"HostError: Error(Contract, #10)\n"
        f"Event log (newest first):\n"
        f"   0: [Diagnostic Event] contract:{TOKEN}, topics:[error, Error(Contract, #10)], data:\"x\"\n"
        f"   1: [Diagnostic Event] topics:[fn_call, {TOKEN}, transfer], data:[]"
    )
    wallet_error = (
        f"HostError: Error(Contract, #8)\n"
        f"   0: [Diagnostic Event] contract:{WALLET}, topics:[error, Error(Contract, #8)], data:\"x\"\n"
        f"   1: [Diagnostic Event] topics:[fn_call, {WALLET}, __check_auth], data:[]"
    )
    messages = [
        "HostError: Error(Contract, #1)",
        "HostError: Error(Contract, #16)",
        "HostError: Error(Contract, #21)",
        "HostError: Error(Contract, #7)",
        wallet_error,
        token_error,
        "HostError: Error(Contract, #99)",
        "HostError: Error(WasmVm, InvalidAction)",
        "nothing relevant",
    ]
    return [{"message": message, "name": contract_error_name(message)} for message in messages]


def connect_cases() -> dict:
    connection = connect_with_oryne(
        client_id="app_demo",
        redirect_uri="https://example.com/oryne/callback",
        per_tx="2",
        budget="50.5",
        window_days=7,
        payees=[PAYEE, WALLET],
        expires_at=1900000000,
        name="Trip planner",
        state="statestatestate",
        secret=AGENT_SECRET,
        dashboard_url="https://pay.oryne.org",
    )
    query = {key: values[0] for key, values in parse_qs(urlsplit(connection.url).query).items()}
    return {
        "secret": AGENT_SECRET,
        "options": {
            "clientId": "app_demo",
            "redirectUri": "https://example.com/oryne/callback",
            "perTx": "2",
            "budget": "50.5",
            "windowDays": 7,
            "payees": [PAYEE, WALLET],
            "expiresAt": 1900000000,
            "name": "Trip planner",
            "state": "statestatestate",
            "dashboardUrl": "https://pay.oryne.org",
        },
        "path": urlsplit(connection.url).path,
        "origin": "https://pay.oryne.org",
        "query": query,
        "publicKey": agent.public_key,
        "callbacks": [
            {
                "url": f"https://example.com/oryne/callback?wallet={WALLET}&agent={agent.public_key}&tx=abc123&state=statestatestate",
                "state": "statestatestate",
                "result": {"wallet": WALLET, "agent": agent.public_key, "tx": "abc123"},
            },
            {
                "url": f"https://example.com/oryne/callback?wallet={WALLET}&agent={agent.public_key}&state=statestatestate",
                "state": "statestatestate",
                "result": {"wallet": WALLET, "agent": agent.public_key, "tx": None},
            },
            {
                "url": "https://example.com/oryne/callback?error=access_denied&state=statestatestate",
                "state": "statestatestate",
                "error": "access_denied",
            },
            {
                "url": f"https://example.com/oryne/callback?wallet={WALLET}&agent={agent.public_key}&state=other",
                "state": "statestatestate",
                "error": "state_mismatch",
            },
            {
                "url": "https://example.com/oryne/callback?state=statestatestate",
                "state": "statestatestate",
                "error": "invalid_response",
            },
        ],
    }


def api_auth() -> dict:
    timestamp = 1790000000
    pathname = "/v1/agent/approvals"
    message = f"oryne-agent\nPOST\n{pathname}\n{timestamp}".encode()
    return {
        "method": "POST",
        "pathname": pathname,
        "timestamp": timestamp,
        "header": f"{agent.public_key}.{timestamp}.{b64(agent.sign(message))}",
    }


fixture = {
    "note": "Generated by packages/fixtures/generate.py from the Python reference SDK. Do not edit by hand.",
    "passphrase": PASSPHRASE,
    "agentSecret": AGENT_SECRET,
    "agentPublicKey": agent.public_key,
    "agentPublicKeyHex": agent.raw_public_key().hex(),
    "wallet": WALLET,
    "walletHex": bytes(range(1, 33)).hex(),
    "token": TOKEN,
    "payee": PAYEE,
    "source": SOURCE,
    "units": {
        "valid": [[a, str(to_base_units(a))] for a in ["0", "1", "0.008", "25.5", "0.0000001", "1000000"]],
        "invalid": ["-1", "1e3", "0.00000001", "abc", "", "1.", " ", "1,5"],
        "format": [[str(u), from_base_units(u)] for u in [0, 1, 80000, 10000000, 255000000, 12345678901]],
        "decimals6": [["1.5", str(to_base_units("1.5", 6))], ["0.000001", str(to_base_units("0.000001", 6))]],
    },
    "contractErrors": error_cases(),
    "agentSignatureScval": {
        "publicKeyHex": agent.raw_public_key().hex(),
        "signatureHex": bytes(range(64)).hex(),
        "xdr": agent_signature_scval(agent.raw_public_key(), bytes(range(64))).to_xdr(),
    },
    "transferTx": [
        {"sequence": 12345, "amount": 80000, "maxTime": 1790000120, "xdr": transfer_tx(12345, 80000, 1790000120)},
        {"sequence": 9007199254740993, "amount": 123456789012345678, "maxTime": 1800000000, "xdr": transfer_tx(9007199254740993, 123456789012345678, 1800000000)},
    ],
    "signEntry": [
        sign_case("legacy credentials", x.SorobanCredentialsType.SOROBAN_CREDENTIALS_ADDRESS, 7770001, 80000, 61000100),
        sign_case("address-bound (V2) credentials", x.SorobanCredentialsType.SOROBAN_CREDENTIALS_ADDRESS_V2, -5550002, 25000000, 61000200),
    ],
    "apiAuth": api_auth(),
    "connect": connect_cases(),
    "headers": {
        "object": {"success": True, "transaction": "abc", "ledger": 61, "payer": WALLET},
        "base64": b64(json.dumps({"success": True, "transaction": "abc", "ledger": 61, "payer": WALLET}, separators=(",", ":")).encode()),
    },
    "requirements": {
        "network": "stellar-testnet",
        "asset": TOKEN,
        "payTo": PAYEE,
        "price": "0.05",
        "maxAmountRequired": str(to_base_units("0.05")),
    },
    "accountEntry": {
        # LedgerEntryData for an account: what getLedgerEntries returns. Only the sequence matters.
        "xdr": None,
        "sequence": 987654321012,
    },
}

# An AccountEntry with a known sequence number, for the RPC "load account" step.
account = x.LedgerEntryData(
    type=x.LedgerEntryType.ACCOUNT,
    account=x.AccountEntry(
        account_id=x.AccountID(Keypair.from_public_key(SOURCE).xdr_public_key()),
        balance=x.Int64(1000000000),
        seq_num=x.SequenceNumber(x.Int64(fixture["accountEntry"]["sequence"])),
        num_sub_entries=x.Uint32(0),
        inflation_dest=None,
        flags=x.Uint32(0),
        home_domain=x.String32(b""),
        thresholds=x.Thresholds(b"\x01\x00\x00\x00"),
        signers=[],
        ext=x.AccountEntryExt(0),
    ),
)
fixture["accountEntry"]["xdr"] = account.to_xdr()

out = Path(__file__).with_name("conformance.json")
out.write_text(json.dumps(fixture, indent=2) + "\n", encoding="utf-8")
print(f"wrote {out}")
