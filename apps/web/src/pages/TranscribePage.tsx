import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { apiFetch } from "../api/client";

interface TranscribeResult {
  conversation_id: number;
  run_id: string;
}

/** 外部策略转写：来源平台选择/自动、粘贴源码、提交后跳转会话。 */
export function TranscribePage() {
  const navigate = useNavigate();
  const [platform, setPlatform] = useState("auto");
  const [sourceCode, setSourceCode] = useState("");
  const [status, setStatus] = useState("");

  const submit = async () => {
    setStatus("");
    try {
      const res = await apiFetch<TranscribeResult>("/chat/transcribe", {
        method: "POST",
        body: JSON.stringify({ source_platform: platform, source_code: sourceCode }),
      });
      navigate(`/conversations/${res.conversation_id}`);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "提交失败");
    }
  };

  return (
    <div data-testid="transcribe-page">
      <h2>外部策略转写</h2>
      {status && <div role="status">{status}</div>}
      <label>
        来源平台{" "}
        <select
          data-testid="platform-select"
          value={platform}
          onChange={(e) => setPlatform(e.target.value)}
        >
          <option value="auto">自动识别</option>
          <option value="wenhua">文华财经</option>
          <option value="tonghuashun">同花顺</option>
          <option value="mt4">MT4</option>
        </select>
      </label>
      <textarea
        data-testid="source-code-input"
        rows={14}
        spellCheck={false}
        style={{ fontFamily: "monospace", width: "100%" }}
        placeholder="粘贴外部策略源码"
        value={sourceCode}
        onChange={(e) => setSourceCode(e.target.value)}
      />
      <button
        data-testid="transcribe-submit"
        disabled={!sourceCode.trim()}
        onClick={() => void submit()}
      >
        开始转写
      </button>
    </div>
  );
}
