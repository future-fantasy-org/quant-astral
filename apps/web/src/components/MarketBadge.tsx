import { Badge } from '@/components/ui/badge'
import { MARKET_LABEL } from '@/lib/format'

export function MarketBadge({ market, referenceMarket }: { market?: string; referenceMarket?: string }) {
  if (referenceMarket && referenceMarket !== market) {
    return <Badge variant="outline">{MARKET_LABEL[referenceMarket] ?? referenceMarket}</Badge>
  }
  if (!market) return null
  const isFutures = market === 'futures'
  return <Badge variant={isFutures ? 'warn' : 'default'}>{MARKET_LABEL[market] ?? market}</Badge>
}
