""""Connect with Oryne", for apps.

Your app makes an agent key of its own and sends the user to Oryne to approve it
with limits. The user signs it onto their wallet; the contract enforces the
limits. You never see their money or their keys, and they can pause or remove
your app at any time.

>>> connection = connect_with_oryne(client_id="app_…", redirect_uri="https://example.com/cb",
...                                 per_tx="2", budget="50")
>>> # store connection.secret and connection.state for this user, then send them to connection.url
>>> agent = complete_connection(callback_url, state=connection.state, secret=connection.secret)
>>> agent.fetch("https://paid.example.com/data")
"""

from __future__ import annotations

import re
import secrets
from dataclasses import dataclass
from urllib.parse import parse_qs, urlencode, urlsplit, urlunsplit

from stellar_sdk import Keypair

from .agent import OryneAgent

DEFAULT_DASHBOARD_URL = "https://pay.oryne.org"

_AMOUNT = re.compile(r"^\d+(\.\d{1,7})?$")


class ConnectError(Exception):
    """The user said no, or the connection failed. ``code`` is ``"access_denied"`` when they declined."""

    def __init__(self, code: str, message: str | None = None) -> None:
        super().__init__(
            message
            or ("The user declined to connect their wallet" if code == "access_denied" else f"Connecting failed: {code}")
        )
        self.code = code


@dataclass(frozen=True)
class Connection:
    url: str
    """Send the user here."""
    secret: str
    """The new agent's secret key. Keep it server-side, per user; it is not stored anywhere else."""
    public_key: str
    """The agent's public key (``G…``)."""
    state: str
    """Keep this and pass it to :func:`complete_connection` to check the user came back from your request."""


@dataclass(frozen=True)
class ConnectResult:
    wallet: str
    """The user's wallet (``C…``)."""
    agent: str
    """The agent key that was connected (``G…``)."""
    tx: str | None = None
    """The transaction that added it, when Oryne reports it."""


def _amount(value: str | int | float, field: str) -> str:
    text = str(value).strip()
    if not _AMOUNT.match(text) or float(text) <= 0:
        raise ValueError(f'{field} must be a positive amount like "2" or "0.5"')
    return text


def connect_with_oryne(
    *,
    client_id: str,
    redirect_uri: str,
    per_tx: str | int | float,
    budget: str | int | float,
    window_days: float = 30,
    payees: list[str] | None = None,
    expires_at: int | None = None,
    name: str | None = None,
    state: str | None = None,
    secret: str | None = None,
    dashboard_url: str = DEFAULT_DASHBOARD_URL,
) -> Connection:
    """Starts a connection: makes the agent key and the address to send the user to.

    :param client_id: Your app's client ID, from the developer console under Apps.
    :param redirect_uri: Where Oryne sends the user afterwards; one of the addresses registered for the app.
    :param per_tx: Most the app can pay in one payment, in USDC.
    :param budget: Most the app can pay per period, in USDC.
    :param window_days: The period for the budget, in days.
    :param payees: Stellar addresses the app may pay. Leave out to allow any service.
    :param expires_at: Unix time (seconds) when the connection stops working. Leave out for no end date.
    :param name: What to call this connection in the user's dashboard. Defaults to your app's name.
    :param state: An unguessable value you keep per user and check on return. Made for you if left out.
    :param secret: Use a key you already made, instead of a new one.
    """
    if not client_id:
        raise ValueError("client_id is required")
    if not redirect_uri:
        raise ValueError("redirect_uri is required")
    per_tx_text = _amount(per_tx, "per_tx")
    budget_text = _amount(budget, "budget")
    if float(per_tx_text) > float(budget_text):
        raise ValueError("per_tx cannot exceed budget")
    if not window_days > 0:
        raise ValueError("window_days must be positive")

    keypair = Keypair.from_secret(secret) if secret else Keypair.random()
    state = state or secrets.token_hex(16)
    params = {
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "agent": keypair.public_key,
        "per_tx": per_tx_text,
        "budget": budget_text,
        "window_days": f"{window_days:g}",
        "state": state,
    }
    if payees:
        params["payees"] = ",".join(payees)
    if expires_at:
        params["expires"] = str(int(expires_at))
    if name:
        params["name"] = name
    base = urlsplit(dashboard_url)
    url = urlunsplit((base.scheme, base.netloc, "/app/connect", urlencode(params), ""))
    return Connection(url=url, secret=keypair.secret, public_key=keypair.public_key, state=state)


def parse_connect_callback(callback_url: str, expected_state: str) -> ConnectResult:
    """Reads the address the user was sent back to.

    Raises :class:`ConnectError` if they declined, and ``ValueError`` if ``state`` doesn't match
    what you stored, which means the request didn't start from your app.
    """
    params = {key: values[0] for key, values in parse_qs(urlsplit(callback_url).query).items()}
    if not expected_state or not secrets.compare_digest(params.get("state", ""), expected_state):
        raise ValueError("The state does not match: this did not start from your app")
    if params.get("error"):
        raise ConnectError(params["error"])
    if not params.get("wallet") or not params.get("agent"):
        raise ConnectError("invalid_response", "Oryne did not return a wallet and agent")
    return ConnectResult(wallet=params["wallet"], agent=params["agent"], tx=params.get("tx"))


def complete_connection(
    callback_url: str,
    *,
    state: str,
    secret: str,
    api_url: str | None = None,
) -> OryneAgent:
    """Finishes a connection and returns an agent that pays from the user's wallet, inside the limits they approved.

    ``secret`` must be the one from :func:`connect_with_oryne` for this user. The agent has a
    ``wallet`` attribute with the user's wallet address.
    """
    result = parse_connect_callback(callback_url, state)
    agent = OryneAgent(secret, api_url=api_url)
    if agent.public_key != result.agent:
        raise ValueError("The secret does not belong to the connected agent")
    agent.wallet = result.wallet  # type: ignore[attr-defined]
    return agent
