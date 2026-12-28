"""Unit tests for "Connect with Oryne". No network."""

from __future__ import annotations

from urllib.parse import parse_qs, urlsplit

import pytest
from stellar_sdk import Keypair

from oryne import (
    ConnectError,
    complete_connection,
    connect_with_oryne,
    parse_connect_callback,
)

BASE = {"client_id": "app_1", "redirect_uri": "https://example.com/cb", "per_tx": "2", "budget": 50}


def test_builds_a_consent_address_with_the_limits_and_a_fresh_key():
    connection = connect_with_oryne(**BASE, window_days=7, payees=["GA", "GB"], name="My app")
    url = urlsplit(connection.url)
    query = {key: values[0] for key, values in parse_qs(url.query).items()}
    assert f"{url.scheme}://{url.netloc}{url.path}" == "https://pay.oryne.org/app/connect"
    assert query["client_id"] == "app_1"
    assert query["redirect_uri"] == "https://example.com/cb"
    assert query["agent"] == connection.public_key
    assert (query["per_tx"], query["budget"], query["window_days"]) == ("2", "50", "7")
    assert query["payees"] == "GA,GB"
    assert query["state"] == connection.state
    assert Keypair.from_secret(connection.secret).public_key == connection.public_key
    assert connect_with_oryne(**BASE).secret != connection.secret


@pytest.mark.parametrize(
    "change",
    [{"per_tx": "0"}, {"per_tx": "60"}, {"budget": "lots"}, {"client_id": ""}],
)
def test_rejects_bad_limits(change):
    with pytest.raises(ValueError):
        connect_with_oryne(**{**BASE, **change})


def test_reads_the_callback_and_checks_state():
    connection = connect_with_oryne(**BASE)
    ok = f"https://example.com/cb?wallet=CWALLET&agent={connection.public_key}&tx=abc&state={connection.state}"
    result = parse_connect_callback(ok, connection.state)
    assert (result.wallet, result.agent, result.tx) == ("CWALLET", connection.public_key, "abc")
    with pytest.raises(ValueError):
        parse_connect_callback(ok, "other")
    with pytest.raises(ValueError):
        parse_connect_callback(ok, "")


def test_a_declined_connection_raises_connect_error():
    with pytest.raises(ConnectError) as caught:
        parse_connect_callback("https://example.com/cb?error=access_denied&state=s", "s")
    assert caught.value.code == "access_denied"


def test_complete_connection_returns_an_agent_for_the_connected_key_only():
    connection = connect_with_oryne(**BASE)
    callback = f"https://example.com/cb?wallet=CWALLET&agent={connection.public_key}&state={connection.state}"
    agent = complete_connection(callback, state=connection.state, secret=connection.secret)
    assert agent.public_key == connection.public_key
    assert agent.wallet == "CWALLET"
    with pytest.raises(ValueError):
        complete_connection(callback, state=connection.state, secret=Keypair.random().secret)
