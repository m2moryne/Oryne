# oryne (Python)

Give an AI agent a wallet it can spend from, with limits it cannot break.

`agent.fetch()` makes an HTTP request. When a service answers `402 Payment Required` ([x402](https://x402.org)), it pays in USDC from the agent's Oryne wallet on Stellar and retries. The wallet's smart contract checks every payment against the mandate the owner set: per-payment limit, budget, allowed payees, expiry. Nothing the agent does can get past it.

The same SDK as [`@oryne/agent`](https://www.npmjs.com/package/@oryne/agent) for TypeScript, for Python agents: LangChain, CrewAI, LlamaIndex, or a plain script. It also has the other side: [charge agents per request](#get-paid-by-agents) from a FastAPI or Flask API.

```sh
pip install oryne
```

Needs Python 3.10 or later.

## Use

Connect an agent in the [Oryne dashboard](https://pay.oryne.org/app). You get its secret key once.

```python
import os
from oryne import OryneAgent

agent = OryneAgent(os.environ["ORYNE_AGENT_SECRET"])

response = agent.fetch("https://api.example.com/search", params={"q": "stellar"})
print(response.json())
```

`fetch` takes the same keyword arguments as `httpx.Client.request` (`params`, `json`, `headers`, `content`, …) and returns an `httpx.Response`.

When the wallet refuses a payment, `fetch` raises `PaymentRefusedError` with the reason (`OverPerTxLimit`, `OverBudget`, `PayeeNotAllowed`, …). The agent can then ask the owner:

```python
from oryne import PaymentRefusedError

try:
    agent.fetch(url)
except PaymentRefusedError as refused:
    if refused.source != "wallet":
        raise  # refused before signing, see below
    approval = agent.request_approval(
        pay_to=refused.requirements["payTo"],
        amount="30",
        description="Research report for the weekly summary",
        resource=refused.requirements["resource"],
        reason=refused.reason,
    )
    agent.wait_for_approval(approval["id"])  # the owner approves in the dashboard
    agent.fetch(url)                         # now within what was approved
```

## Add "Connect with Oryne" to your app

Let your users pay from their own Oryne wallet. Your app makes an agent key; the user approves limits on
Oryne's screen; the contract enforces them. You never touch their money or keys. Register the app under
**Apps** in the [developer console](https://pay.oryne.org/app/developers/apps) to get a client ID.

```python
from oryne import ConnectError, complete_connection, connect_with_oryne

# 1. A user taps "Connect Oryne": make a key for them and send them to connection.url.
connection = connect_with_oryne(
    client_id="app_…",
    redirect_uri="https://yourapp.com/oryne/callback",  # registered for the app
    per_tx="2",  # most per payment, USDC
    budget="50",  # most per period
    window_days=30,
)
# Keep connection.secret and connection.state for this user in your database.

# 2. They approve and come back to your redirect_uri. Finish, then pay as usual.
try:
    agent = complete_connection(callback_url, state=connection.state, secret=connection.secret)
    response = agent.fetch("https://paid.example.com/data")  # refused, not paid, if over their limits
except ConnectError as error:
    ...  # error.code == "access_denied" if they declined
```

## Check a payment before signing

The wallet contract is the hard limit. Before signing, the SDK can also check whether a payment request makes sense at all. That catches a request that is inside the mandate but still wrong: a service that suddenly asks for more, or a hijacked endpoint that asks to be paid at someone else's address.

```python
agent = OryneAgent(
    os.environ["ORYNE_AGENT_SECRET"],
    payees="directory",  # only services in the Oryne directory, at the address they're listed with
    # Your own rule, last before signing: True to pay, or a reason to refuse.
    before_pay=lambda payment: payment.url.startswith("https://api.example.com/") or "only example.com",
)

# This search should cost at most 0.10; a 402 asking more is refused unpaid.
agent.fetch("https://api.example.com/search?q=stellar", max_price="0.10")
```

A refusal here raises `PaymentRefusedError` with `source == "client"`. Nothing was signed and no money moved. Refusals from the wallet contract have `source == "wallet"`.

The directory doesn't verify who owns a listed URL yet. `payees="directory"` stops payments to unlisted hosts and to addresses a host isn't listed with, but for a guarantee, set the allowed payees in the agent's on-chain mandate in the dashboard.

## Options

| Option | |
|---|---|
| `secret` | The agent's secret key (`S…`). |
| `api_url` | Oryne API. Defaults to `ORYNE_API_URL`, then `https://testnet-apiv1.oryne.org` (Stellar testnet). |
| `max_per_request` | Most this client pays for one request, whatever a service asks, e.g. `"1"`. |
| `payees` | Who it may pay: `"any"` (default), `"directory"`, or a list of Stellar addresses. |
| `before_pay` | `(PaymentCheck) -> True \| False \| reason`. Last say before signing. |
| `on_payment` | Called with a `PaymentEvent`: `paying`, then `paid` or `refused`. |
| `http` | Your own `httpx.Client`, e.g. with other timeouts or a proxy. |

Per request: `agent.fetch(url, max_price="0.10", on_payment=...)`.

Amounts are strings (`"0.05"`), never floats, so money doesn't depend on float rounding.

Other methods: `agent.me()` (the agent, its mandate and what's left of its budget), `agent.approval(id)`. `OryneAgent` is a context manager that closes its HTTP client.

## As tools for your agent framework

`oryne.tools` gives your model the same four tools as Oryne's MCP server: `fetch_paid` (fetch a URL, paying a 402 inside the mandate), `wallet_status`, `request_approval` and `find_service`. Each returns text for the model; a refused payment comes back as an explanation, not an exception. The wallet contract enforces the mandate whatever the model asks.

**LangChain / LangGraph** (`pip install "oryne[langchain]"`):

```python
from oryne.integrations.langchain import oryne_langchain_tools

tools = oryne_langchain_tools(agent)
llm_with_tools = llm.bind_tools(tools)   # or langgraph's create_react_agent(llm, tools)
```

**CrewAI** (`pip install "oryne[crewai]"`):

```python
from crewai import Agent
from oryne.integrations.crewai import oryne_crewai_tools

researcher = Agent(role="Researcher", goal="...", backstory="...", tools=oryne_crewai_tools(agent))
```

**OpenAI Agents SDK** (`pip install "oryne[openai-agents]"`):

```python
from agents import Agent, Runner
from oryne.integrations.openai_agents import oryne_openai_agents_tools

bot = Agent(name="Researcher", instructions="...", tools=oryne_openai_agents_tools(agent))
Runner.run_sync(bot, "Find the latest notes on x402")
```

**Any OpenAI-style or Claude tool calling** (OpenAI, DeepSeek, Groq, Ollama, Anthropic):

```python
from oryne.tools import anthropic_tools, openai_tools, oryne_tools, run_tool

tools = oryne_tools(agent)
response = client.chat.completions.create(model=..., messages=messages, tools=openai_tools(tools))
for call in response.choices[0].message.tool_calls or []:
    result = run_tool(tools, call.function.name, call.function.arguments)  # text to send back
```

`oryne_tools(agent, approval_timeout=120, max_response_chars=50_000, only=["fetch_paid"])` tunes them; the integrations take the same options.

## Get paid by agents

You run an API and want agents to pay per call, with no accounts, cards or invoices. Put `@pay(...)` under the route:

```sh
pip install "oryne[fastapi]"
```

```python
from fastapi import FastAPI, Request
from oryne.merchant.fastapi import paywall

app = FastAPI()
pay = paywall(pay_to="G...your Stellar address", facilitator="https://testnet-apiv1.oryne.org/v1/x402")

@app.get("/search")
@pay("0.05", "Search results")  # 0.05 USDC per call
async def search(q: str, request: Request):
    payment = request.state.oryne_settlement  # transaction, payer, network
    return {"results": [...]}
```

Flask is the same with `pip install "oryne[flask]"` and `from oryne.merchant.flask import paywall`; the payment is in `g.oryne_settlement`.

Unpaid requests get `402 Payment Required` with what to pay. Paid ones are settled through the Oryne facilitator before your handler runs, in about 5 seconds, and the receipt goes back in the `X-PAYMENT-RESPONSE` header. Payments are final: no chargebacks. Any [x402](https://x402.org) client can pay you, not only Oryne agents. Your address needs a trustline to the USDC the facilitator uses (on mainnet, `https://apiv1.oryne.org/v1/x402`).

For another framework, `Paywall` (or `AsyncPaywall`) does the work and you send the answer:

```python
from oryne.merchant import Paywall

paywall = Paywall(pay_to="G...", facilitator="https://testnet-apiv1.oryne.org/v1/x402")
result = paywall.handle(price="0.05", url=full_request_url, payment_header=request.headers.get("X-PAYMENT"))
# result.paid: serve the request. Otherwise answer result.status (402) with result.body as JSON.
# Either way, send result.receipt (when set) as the X-PAYMENT-RESPONSE header.
```

## Develop

```sh
python -m venv .venv && .venv/bin/pip install -e ".[dev]"
.venv/bin/pytest                                  # unit tests, no network
ORYNE_TESTNET=1 .venv/bin/pytest -m testnet       # end to end on Stellar testnet
```

The unit tests compare signatures and encodings with fixtures produced by the TypeScript SDK, so the two can't drift apart.

## Links

- [Oryne](https://pay.oryne.org)
- [@oryne/agent](https://www.npmjs.com/package/@oryne/agent): the TypeScript SDK
- [@oryne/mcp](https://www.npmjs.com/package/@oryne/mcp): the same as tools for MCP clients like Claude
- [Source](https://github.com/m2moryne/Oryne/tree/master/packages/python)

MIT licensed.
