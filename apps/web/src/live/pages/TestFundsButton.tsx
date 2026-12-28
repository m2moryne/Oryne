import { Coins } from 'lucide-react'
import { Button } from '../../components/Button'
import { api } from '../api'
import { useLive } from '../LiveContext'
import { ErrorNote, useAction } from '../shared'

/** How much test USDC one press adds. The faucet allows up to 1,000 at a time. */
const AMOUNT = '100'

/** Test mode: whether this dashboard is on the testnet API, where money is free. */
export const useIsTestnet = () => useLive().info?.network !== 'stellar-mainnet'

/**
 * Test mode's replacement for "Add money": one press puts free test USDC in the
 * wallet from the Oryne faucet. Nothing to choose, nothing to pay.
 */
export function TestFundsButton({ size = 'sm', onDone }: { size?: 'sm' | 'md'; onDone?: () => Promise<unknown> | void }) {
  const live = useLive()
  const fund = useAction()
  if (!live.info?.faucet || !live.wallet) return null
  const walletId = live.wallet.id
  return (
    <>
      <Button
        size={size}
        leadingIcon={Coins}
        disabled={fund.busy}
        onClick={() =>
          fund.run(async () => {
            await api('/v1/faucet', { body: { to: walletId, amount: AMOUNT } })
            await Promise.all([live.refresh(), onDone?.()])
          })
        }
      >
        {fund.busy ? 'Adding…' : `Get ${AMOUNT} test USDC`}
      </Button>
      <ErrorNote error={fund.error} />
    </>
  )
}
