# Connect with Oryne: example app

A small Node app with a **Connect with Oryne** button. A visitor approves limits (1 USDC per payment,
10 per 30 days) on Oryne's consent screen, and the app can then pay a service from their wallet. The
app never sees their money or keys, only an agent key of its own that the wallet's contract limits.

```
npm install
```

1. In the developer console, under **Apps**, register an app with the redirect address
   `http://localhost:3000/oryne/callback`. Copy its client ID.
2. `ORYNE_CLIENT_ID=app_… npm start`, then open <http://localhost:3000>.
3. Sign in at the consent screen, approve, and use **Pay for something**.

Everything it does is in [`src/server.ts`](src/server.ts): `connectWithOryne` to start,
`completeConnection` to finish, then `agent.fetch()` like any Oryne agent. See the
[docs](https://pay.oryne.org/docs#connect).

| Setting | Default |
|---|---|
| `ORYNE_API_URL` | the hosted testnet API |
| `ORYNE_DASHBOARD_URL` | `https://pay.oryne.org` |
| `PAID_URL` | a testnet demo service |
| `PORT` | `3000` |
