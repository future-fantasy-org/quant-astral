import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { apiPage } from "../api/client";

interface AssetHistoryItem {
  id: number;
  name: string;
  market: string;
  run_count: number;
  last_run_at: string | null;
}

interface RunItem {
  id: string;
  status: string;
  market: string;
  period_start?: string;
  period_end?: string;
  created_at: string;
}

interface PageData<T> {
  items: T[];
  total: number;
  has_more: boolean;
  next_offset: number | null;
}

const PAGE_SIZE = 10;

/** 运行历史页：资产分页 → 运行分页两级。 */
export function RunHistoryPage() {
  const [kind, setKind] = useState<"strategy" | "factor">("strategy");
  const [assets, setAssets] = useState<PageData<AssetHistoryItem> | null>(null);
  const [assetOffset, setAssetOffset] = useState(0);
  const [selected, setSelected] = useState<AssetHistoryItem | null>(null);
  const [runs, setRuns] = useState<PageData<RunItem> | null>(null);
  const [, setRunOffset] = useState(0);

  const loadAssets = useCallback(
    async (k: "strategy" | "factor", offset: number) => {
      const base = k === "strategy" ? "/run-history/strategies/page" : "/run-history/factors/page";
      setAssets(await apiPage<AssetHistoryItem>(base, { offset, limit: PAGE_SIZE }));
    },
    []
  );

  const loadRuns = useCallback(
    async (assetId: number, offset: number) => {
      const base =
        kind === "strategy"
          ? "/run-history/strategy-runs/page"
          : "/run-history/factor-runs/page";
      setRuns(await apiPage<RunItem>(base, { [`${kind}_id`]: assetId, offset, limit: PAGE_SIZE }));
    },
    [kind]
  );

  useEffect(() => {
    setAssetOffset(0);
    setSelected(null);
    setRuns(null);
    void loadAssets(kind, 0).catch(() => setAssets(null));
  }, [kind, loadAssets]);

  const resultPath = (r: RunItem, assetId: number) =>
    kind === "strategy"
      ? `/strategies/${assetId}/runs/${r.id}`
      : `/factors/${assetId}/runs/${r.id}`;

  return (
    <div data-testid="run-history">
      <h2>运行历史</h2>
      <div>
        <button data-testid="tab-strategy" onClick={() => setKind("strategy")}>
          策略运行
        </button>
        <button data-testid="tab-factor" onClick={() => setKind("factor")}>
          因子运行
        </button>
      </div>

      <table data-testid="assets-table">
        <thead>
          <tr>
            <th>名称</th>
            <th>市场</th>
            <th>运行次数</th>
            <th>最近运行</th>
          </tr>
        </thead>
        <tbody>
          {(assets?.items ?? []).map((a) => (
            <tr
              key={a.id}
              data-testid={`asset-row-${a.id}`}
              style={{ cursor: "pointer" }}
              onClick={() => {
                setSelected(a);
                setRunOffset(0);
                void loadRuns(a.id, 0).catch(() => setRuns(null));
              }}
            >
              <td>{a.name}</td>
              <td>{a.market}</td>
              <td>{a.run_count}</td>
              <td>{a.last_run_at ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div>
        第 {assetOffset + 1} 组资产，共 {assets?.total ?? 0}
        <button
          disabled={!assets?.has_more}
          onClick={() => {
            const next = assets?.next_offset ?? 0;
            setAssetOffset(next);
            void loadAssets(kind, next);
          }}
        >
          下一页
        </button>
      </div>

      {selected && (
        <section data-testid="runs-section">
          <h3>{selected.name} 的运行</h3>
          <table data-testid="runs-table">
            <thead>
              <tr>
                <th>运行 ID</th>
                <th>状态</th>
                <th>区间</th>
                <th>时间</th>
              </tr>
            </thead>
            <tbody>
              {(runs?.items ?? []).map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link to={resultPath(r, selected.id)} data-testid={`run-link-${r.id}`}>
                      {r.id.slice(0, 8)}
                    </Link>
                  </td>
                  <td>{r.status}</td>
                  <td>
                    {r.period_start ?? "—"} ~ {r.period_end ?? "—"}
                  </td>
                  <td>{r.created_at.slice(0, 19)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div>
            共 {runs?.total ?? 0} 条
            <button
              disabled={!runs?.has_more}
              onClick={() => {
                const next = runs?.next_offset ?? 0;
                setRunOffset(next);
                void loadRuns(selected.id, next);
              }}
            >
              下一页
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
