/** 算力徽标：渲染 myWallet 的 computingPower；钱包不可用时展示占位。 */
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WalletBadge } from "./WalletBadge";
import { useWallet } from "../state/wallet";

const wallet = {
  computingPower: 950,
  freeBalance: 0,
  rechargeBalance: 0,
  giftBalance: 0,
  subscriptionBalance: 0,
  debt: 0,
  expireAt: null,
};

beforeEach(() => {
  useWallet.setState({ wallet: null });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ code: "0", message: "ok", data: wallet, timestamp: 1 }),
    }))
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("WalletBadge", () => {
  it("挂载时请求 myWallet 并渲染 computingPower", async () => {
    render(<WalletBadge />);
    await waitFor(() => {
      expect(screen.getByTestId("wallet-power")).toHaveTextContent("950");
    });
    expect(fetch).toHaveBeenCalledWith(
      "/pandaApi/userWallet/myWallet",
      expect.objectContaining({ headers: expect.anything() })
    );
  });

  it("钱包不可用时展示占位不报错", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 500,
        json: async () => ({ code: "unavailable", message: "x", data: null, trace_id: "" }),
      }))
    );
    render(<WalletBadge />);
    await waitFor(() => {
      expect(fetch).toHaveBeenCalled();
    });
    expect(screen.getByTestId("wallet-power")).toHaveTextContent("--");
  });
});
