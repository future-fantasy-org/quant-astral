import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { apiFetch, apiPage, type Page } from "../api/client";

export interface Asset {
  id: number;
  kind: string;
  name: string;
  description: string;
  market: string;
  reference_market: string | null;
  code: string;
  code_type: string | null;
  revision: number;
}

const FILTERS: { value: string; label: string }[] = [
  { value: "", label: "全部" },
  { value: "stock", label: "股票" },
  { value: "futures", label: "期货" },
  { value: "etf", label: "ETF" },
];

/** 资产库页面：策略/因子共用，market/ETF 筛选、q 搜索、新建弹窗。 */
export function StrategyLibraryPage({ kind }: { kind: "strategy" | "factor" }) {
  const navigate = useNavigate();
  const [marketFilter, setMarketFilter] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState<Page<Asset> | null>(null);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newMarket, setNewMarket] = useState("stock");

  const load = useCallback(
    async (filter: string, query: string) => {
      const params: Record<string, unknown> = { offset: 0, limit: 50 };
      if (filter === "etf") params.reference_market = "etf";
      else if (filter) params.market = filter;
      if (query) params.q = query;
      const data = await apiPage<Asset>(`/${kind}/page`, params);
      setPage(data);
    },
    [kind]
  );

  useEffect(() => {
    void load(marketFilter, "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);

  const applyFilter = (value: string) => {
    setMarketFilter(value);
    void load(value, q);
  };

  const search = () => void load(marketFilter, q);

  const create = async () => {
    const data = await apiFetch<{ id: number }>(`/${kind}`, {
      method: "POST",
      body: JSON.stringify({
        name: newName,
        description: newDesc,
        market: newMarket,
        reference_market: newMarket,
        code_type: kind === "factor" ? "formula" : undefined,
      }),
    });
    setCreating(false);
    navigate(`/${kind}s/${data.id}`);
  };

  return (
    <div data-testid="library-page">
      <h2>{kind === "strategy" ? "策略库" : "因子库"}</h2>
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 12 }}>
        {FILTERS.map((f) => (
          <button
            key={f.value}
            data-testid={`filter-${f.value || "all"}`}
            style={{ fontWeight: marketFilter === f.value ? "bold" : "normal" }}
            onClick={() => applyFilter(f.value)}
          >
            {f.label}
          </button>
        ))}
        <input
          data-testid="search-input"
          placeholder="搜索名称或代码"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <button data-testid="search-btn" onClick={search}>
          搜索
        </button>
        <button data-testid="create-btn" onClick={() => setCreating(true)}>
          新建
        </button>
      </div>

      {creating && (
        <div data-testid="create-modal" style={{ border: "1px solid #ccc", padding: 12 }}>
          <h3>新建{kind === "strategy" ? "策略" : "因子"}</h3>
          <div>
            <input
              data-testid="create-name"
              placeholder="名称"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
          </div>
          <div>
            <input
              data-testid="create-desc"
              placeholder="描述"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
            />
          </div>
          <div>
            <select
              data-testid="create-market"
              value={newMarket}
              onChange={(e) => setNewMarket(e.target.value)}
            >
              <option value="stock">股票</option>
              <option value="futures">期货</option>
            </select>
          </div>
          <button data-testid="create-submit" onClick={() => void create()}>
            创建
          </button>
          <button onClick={() => setCreating(false)}>取消</button>
        </div>
      )}

      <div>
        {(page?.items ?? []).map((a) => (
          <div
            key={a.id}
            data-testid={`asset-card-${a.id}`}
            style={{ border: "1px solid #ddd", padding: 8, margin: "8px 0" }}
            onClick={() => navigate(`/${kind}s/${a.id}`)}
          >
            <strong>{a.name}</strong>
            <span>
              {" "}
              · {a.market}
              {a.reference_market ? `/${a.reference_market}` : ""} · rev {a.revision}
            </span>
            {a.description && <div style={{ color: "#666" }}>{a.description}</div>}
          </div>
        ))}
        {page && page.items.length === 0 && <div>暂无资产</div>}
      </div>
    </div>
  );
}
