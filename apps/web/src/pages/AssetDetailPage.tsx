import { useCallback, useEffect, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { ApiClientError, apiFetch, apiPage, type Page } from "../api/client";
import { useWallet } from "../state/wallet";

export interface Asset {
  id: number;
  kind: string;
  name: string;
  description: string;
  market: string;
  reference_market: string | null;
  code: string;
  code_type: string | null;
  parameters: Record<string, Record<string, unknown>>;
  revision: number;
}

export interface AssetVersion {
  id: number;
  version_number: number;
  name: string;
  code: string;
  created_at: string;
}

interface ValidationError {
  category: string;
  message: string;
  line: number;
}

/** 资产详情页：策略/因子共用编辑器、校验、保存（乐观锁）、版本面板。 */
export function AssetDetailPage() {
  const { kind } = useParams<{ kind: string }>();
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  // 路由未携带 kind 参数时以路径推导（/factors/:id）
  const pathKind = location.pathname.startsWith("/factors") ? "factor" : "strategy";
  const assetKind = (kind ?? pathKind).startsWith("factor") ? "factor" : "strategy";

  const [asset, setAsset] = useState<Asset | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [code, setCode] = useState("");
  const [codeType, setCodeType] = useState<string>("formula");
  const [revision, setRevision] = useState(1);
  const [validation, setValidation] = useState<{ ok: boolean; errors: ValidationError[] } | null>(null);
  const [conflict, setConflict] = useState(false);
  const [message, setMessage] = useState("");
  const [versions, setVersions] = useState<Page<AssetVersion> | null>(null);

  const loadVersions = useCallback(
    async (aid: string) => {
      try {
        setVersions(await apiPage<AssetVersion>(`/${assetKind}/${aid}/versions`, { offset: 0, limit: 50 }));
      } catch {
        /* 版本加载失败不阻塞编辑 */
      }
    },
    [assetKind]
  );

  useEffect(() => {
    if (!id) return;
    void (async () => {
      const a = await apiFetch<Asset>(`/${assetKind}/${id}`);
      setAsset(a);
      setName(a.name);
      setDescription(a.description);
      setCode(a.code ?? "");
      setCodeType(a.code_type ?? "formula");
      setRevision(a.revision);
      void loadVersions(id);
    })();
  }, [assetKind, id, loadVersions]);

  const validate = async () => {
    setMessage("");
    const path =
      assetKind === "factor" ? "/factor/validate-code" : "/strategy/validate-code";
    const body =
      assetKind === "factor"
        ? { code, code_type: codeType, market: asset?.market ?? "stock", scope: "analysis" }
        : {
            code,
            market: asset?.market ?? "stock",
            reference_market: asset?.reference_market ?? asset?.market ?? "stock",
            scope: "backtest",
          };
    const result = await apiFetch<{ ok: boolean; errors: ValidationError[] }>(path, {
      method: "POST",
      body: JSON.stringify(body),
    });
    setValidation(result);
  };

  const save = async () => {
    setConflict(false);
    setMessage("");
    try {
      const updated = await apiFetch<Asset>(`/${assetKind}/${id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name,
          description,
          code,
          ...(assetKind === "factor" ? { code_type: codeType } : {}),
          revision,
        }),
      });
      setRevision(updated.revision);
      setMessage("已保存");
    } catch (e) {
      if (e instanceof ApiClientError && e.code === "conflict") {
        setConflict(true);
      } else {
        setMessage(e instanceof Error ? e.message : "保存失败");
      }
    }
  };

  const saveVersion = async () => {
    setMessage("");
    const v = await apiFetch<AssetVersion>(`/${assetKind}/${id}/versions`, {
      method: "POST",
      body: JSON.stringify({ name: `v${(versions?.total ?? 0) + 1}` }),
    });
    setMessage(`已保存版本 ${v.name}`);
    if (id) void loadVersions(id);
  };

  const restoreVersion = async (vid: number) => {
    const updated = await apiFetch<Asset>(`/${assetKind}/${id}/versions/${vid}/restore`, {
      method: "POST",
    });
    setCode(updated.code ?? "");
    setCodeType(updated.code_type ?? codeType);
    setRevision(updated.revision);
    setMessage("已恢复版本");
    if (id) void loadVersions(id);
  };

  const deleteVersion = async (vid: number) => {
    await apiFetch(`/${assetKind}/${id}/versions/${vid}`, { method: "DELETE" });
    if (id) void loadVersions(id);
  };

  const runNow = async () => {
    setMessage("");
    try {
      const path =
        assetKind === "factor"
          ? `/factor/run-analysis/${id}`
          : `/strategy/run-backtest/${id}`;
      const submitted = await apiFetch<{ id: string; status: string }>(path, {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({}),
      });
      void useWallet.getState().refresh(); // 任务受理后刷新算力余额
      navigate(`/${assetKind === "factor" ? "factors" : "strategies"}/${id}/runs/${submitted.id}`);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "运行提交失败");
    }
  };

  // AI 优化：创建关联该策略的对话并立即发起优化请求
  const aiOptimize = async () => {
    setMessage("");
    try {
      const res = await apiFetch<{ conversation_id: number }>("/chat/runs", {
        method: "POST",
        body: JSON.stringify({ input: "AI 优化", active_strategy_id: Number(id) }),
      });
      navigate(`/conversations/${res.conversation_id}`);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "AI 优化发起失败");
    }
  };

  // 参数调优：弹窗填写 objective + 参数空间 JSON
  const [tuningOpen, setTuningOpen] = useState(false);
  const [tuningObjective, setTuningObjective] = useState("annual_return");
  const [tuningSpace, setTuningSpace] = useState('{"fast_days": [3, 5, 8]}');
  const startTuning = async () => {
    setMessage("");
    try {
      const space = JSON.parse(tuningSpace) as Record<string, unknown[]>;
      await apiFetch(`/strategy/${id}/parameter-tunings`, {
        method: "POST",
        body: JSON.stringify({ objective: tuningObjective, param_space: space, baseline: true }),
      });
      setTuningOpen(false);
      setMessage("调优任务已创建");
      navigate("/tunings");
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "调优任务创建失败");
    }
  };

  const aiFix = async () => {
    setMessage("");
    try {
      const res = await apiFetch<{ conversation_id: number }>("/chat/runs", {
        method: "POST",
        body: JSON.stringify({ input: "AI 修复这个策略", active_strategy_id: Number(id) }),
      });
      navigate(`/conversations/${res.conversation_id}`);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "AI 修复发起失败");
    }
  };

  return (
    <div data-testid="asset-detail">
      <h2>{assetKind === "strategy" ? "策略详情" : "因子详情"}</h2>
      {conflict && (
        <div data-testid="conflict-banner" role="alert" style={{ color: "red" }}>
          保存冲突：修订号过期，资产已被他人修改，请刷新后重试。
        </div>
      )}
      {message && <span role="status">{message}</span>}
      <div>
        <label>
          名称{" "}
          <input data-testid="name-input" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          描述{" "}
          <input
            data-testid="desc-input"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
      </div>

      {assetKind === "factor" && (
        <div>
          类型：
          <label>
            <input
              type="radio"
              name="code-type"
              checked={codeType === "formula"}
              onChange={() => setCodeType("formula")}
            />
            formula
          </label>
          <label>
            <input
              type="radio"
              name="code-type"
              checked={codeType === "python"}
              onChange={() => setCodeType("python")}
            />
            python
          </label>
        </div>
      )}

      <textarea
        data-testid="code-editor"
        value={code}
        rows={12}
        spellCheck={false}
        style={{ fontFamily: "monospace", width: "100%" }}
        onChange={(e) => setCode(e.target.value)}
      />
      <div style={{ display: "flex", gap: 8 }}>
        <button data-testid="validate-btn" onClick={() => void validate()}>
          校验代码
        </button>
        <button data-testid="save-btn" onClick={() => void save()}>
          保存
        </button>
        <button data-testid="save-version-btn" onClick={() => void saveVersion()}>
          保存版本
        </button>
        <button data-testid="run-btn" onClick={() => void runNow()}>
          {assetKind === "factor" ? "运行分析" : "运行回测"}
        </button>
        {assetKind === "strategy" && (
          <>
            <button data-testid="tuning-btn" onClick={() => setTuningOpen(true)}>
              参数调优
            </button>
            <button data-testid="ai-optimize-btn" onClick={() => void aiOptimize()}>
              AI 优化
            </button>
          </>
        )}
      </div>

      {assetKind === "strategy" && tuningOpen && (
        <div data-testid="tuning-dialog" role="dialog" aria-label="创建参数调优任务">
          <h3>创建参数调优任务</h3>
          <label>
            目标指标{" "}
            <select
              data-testid="tuning-objective"
              value={tuningObjective}
              onChange={(e) => setTuningObjective(e.target.value)}
            >
              <option value="annual_return">annual_return</option>
              <option value="sharpe">sharpe</option>
            </select>
          </label>
          <label>
            参数空间 JSON{" "}
            <textarea
              data-testid="tuning-space"
              value={tuningSpace}
              rows={4}
              spellCheck={false}
              onChange={(e) => setTuningSpace(e.target.value)}
            />
          </label>
          <button data-testid="tuning-submit-btn" onClick={() => void startTuning()}>
            创建任务
          </button>
          <button onClick={() => setTuningOpen(false)}>关闭</button>
        </div>
      )}

      {validation && validation.ok && <div data-testid="validation-ok">校验通过</div>}
      {validation && !validation.ok && (
        <div data-testid="validation-errors" style={{ color: "red" }}>
          {validation.errors.map((e, i) => (
            <div key={i}>
              [{e.category}] 行 {e.line}: {e.message}
            </div>
          ))}
          {assetKind === "strategy" && (
            <button data-testid="ai-fix-btn" onClick={() => void aiFix()}>
              AI 修复
            </button>
          )}
        </div>
      )}

      <section data-testid="version-panel">
        <h3>版本</h3>
        <ul>
          {(versions?.items ?? []).map((v) => (
            <li key={v.id}>
              #{v.version_number} {v.name}
              <button onClick={() => void restoreVersion(v.id)}>恢复</button>
              <button onClick={() => void deleteVersion(v.id)}>删除</button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
