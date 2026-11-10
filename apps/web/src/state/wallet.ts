/** 算力钱包全局状态：侧栏徽标展示 computingPower；任务受理后 refresh。 */
import { create } from "zustand";

export interface Wallet {
  computingPower: number;
  freeBalance: number;
  rechargeBalance: number;
  giftBalance: number;
  subscriptionBalance: number;
  debt: number;
  expireAt: string | null;
}

interface WalletState {
  wallet: Wallet | null;
  refresh: () => Promise<void>;
}

export const useWallet = create<WalletState>((set) => ({
  wallet: null,
  refresh: async () => {
    try {
      const { apiFetchFull } = await import("../api/client");
      const wallet = await apiFetchFull<Wallet>("/pandaApi/userWallet/myWallet");
      set({ wallet });
    } catch {
      /* 钱包不可用不阻塞页面；展示端保持空态 */
    }
  },
}));
