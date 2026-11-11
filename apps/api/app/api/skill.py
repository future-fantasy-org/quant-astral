# QuantSkill 路由：目录 / 运行分页 / 详情 / 文件下载（防越权）
from fastapi import APIRouter, Depends, Response

from ..core.auth import require_user
from ..core.pagination import page_payload, parse_page
from ..services import skills as skills_svc

router = APIRouter(tags=["skills"])


@router.get("/quant-skills")
def list_skills(q: str | None = None, offset: int = 0, limit: int = 20,
                user: dict = Depends(require_user)):
    offset, limit = parse_page(offset, limit)
    items, total = skills_svc.list_skills(q, offset, limit)
    return page_payload(items, offset, limit, total)


@router.post("/quant-skills/{skill_id}/run")
def run_skill(skill_id: str, body: dict, user: dict = Depends(require_user)):
    return skills_svc.execute_skill(user["id"], skill_id, body.get("args") or {},
                                    conversation_id=body.get("conversation_id"),
                                    chat_run_id=body.get("chat_run_id"))


@router.get("/quant-skill-runs/page")
def runs_page(conversation_id: str | None = None, offset: int = 0, limit: int = 20,
              user: dict = Depends(require_user)):
    offset, limit = parse_page(offset, limit)
    items = skills_svc.page_records(user["id"], conversation_id, offset, limit)
    return page_payload(items, offset, limit)


@router.get("/quant-skill-runs/{record_id}")
def record_detail(record_id: str, user: dict = Depends(require_user)):
    return skills_svc.get_record(record_id, user["id"])


@router.get("/quant-skill-runs/{skill_id}/{run_id}/files/{rel_path:path}")
def download_file(skill_id: str, run_id: str, rel_path: str, user: dict = Depends(require_user)):
    content, media_type = skills_svc.read_file(user["id"], skill_id, run_id, rel_path)
    return Response(content=content, media_type=media_type,
                    headers={"Content-Disposition": f'attachment; filename="{rel_path.split("/")[-1]}"'})
