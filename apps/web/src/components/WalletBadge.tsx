/** 算力徽标：侧栏顶部展示 computingPower；挂载时刷新。 */
import { useEffect } from "react";
import { useWallet } from "../state/wallet";

export function WalletBadge() {
  const wallet = useWallet((s) => s.wallet);
  const refresh = useWallet((s) => s.refresh);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <div className="wallet-badge" data-testid="wallet-badge">
      <span className="wallet-label">算力</span>
      <span className="wallet-value" data-testid="wallet-power">
        {wallet ? wallet.computingPower : "--"}
      </span>
    </div>
  );
}
