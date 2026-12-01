"""Atoms-Demo studio domain logic: quota, ownership, seeds and immutable versions."""

import asyncio
import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

from fastapi import HTTPException, Request
from models.messages import Messages
from models.projects import Projects
from models.usage_counters import UsageCounters
from models.versions import Versions
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

SEED_OWNER = "__seed__"
CLIENT_DAILY_LIMIT = int(os.environ.get("STUDIO_CLIENT_DAILY_LIMIT", "20"))
IP_DAILY_LIMIT = int(os.environ.get("STUDIO_IP_DAILY_LIMIT", "60"))
MAX_HTML_BYTES = 48_000
MAX_PROMPT_CHARS = 500
MAX_INSTRUCTION_CHARS = 500
MAX_ELEMENT_CHARS = 6_000
MAX_BRIEF_CHARS = 2_000
MAX_BRAINSTORM_ROUNDS = 4

_CLIENT_ID_RE = re.compile(r"^[0-9a-fA-F-]{32,36}$")
_SEED_DIR = Path(__file__).resolve().parent.parent / "seeds"
_seed_lock = asyncio.Lock()


# ---------------------------------------------------------------- identity


def validate_client_id(client_id: str) -> str:
    if not client_id or not _CLIENT_ID_RE.match(client_id):
        raise HTTPException(status_code=400, detail="无效的匿名标识，请刷新页面后重试")
    return client_id.lower()


def client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for", "")
    if forwarded:
        return forwarded.split(",")[0].strip()
    real_ip = request.headers.get("x-real-ip")
    if real_ip:
        return real_ip.strip()
    return request.client.host if request.client else "unknown"


# ------------------------------------------------------------------- quota


def _today() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


async def _used(db: AsyncSession, key: str, day: str) -> int:
    result = await db.execute(
        select(func.coalesce(func.sum(UsageCounters.count), 0)).where(
            UsageCounters.subject_key == key, UsageCounters.day == day
        )
    )
    return int(result.scalar_one() or 0)


async def _bump(db: AsyncSession, key: str, day: str, delta: int) -> None:
    result = await db.execute(
        select(UsageCounters)
        .where(UsageCounters.subject_key == key, UsageCounters.day == day)
        .order_by(UsageCounters.id.desc())
        .limit(1)
    )
    row = result.scalars().first()
    if row:
        row.count = max(0, row.count + delta)
    elif delta > 0:
        db.add(UsageCounters(subject_key=key, day=day, count=delta))


async def get_quota(db: AsyncSession, client_id: str, ip: str) -> dict:
    day = _today()
    used_client = await _used(db, f"cid:{client_id}", day)
    used_ip = await _used(db, f"ip:{ip}", day)
    remaining = max(0, min(CLIENT_DAILY_LIMIT - used_client, IP_DAILY_LIMIT - used_ip))
    return {"limit": CLIENT_DAILY_LIMIT, "used": used_client, "remaining": remaining, "day": day}


async def consume_quota(db: AsyncSession, client_id: str, ip: str) -> None:
    quota = await get_quota(db, client_id, ip)
    if quota["remaining"] <= 0:
        raise HTTPException(
            status_code=429,
            detail=f"今日生成额度已用完（每日 {CLIENT_DAILY_LIMIT} 次），请明天再来；种子示例仍可免费查看。",
        )
    day = quota["day"]
    await _bump(db, f"cid:{client_id}", day, 1)
    await _bump(db, f"ip:{ip}", day, 1)
    await db.commit()


async def refund_quota(db: AsyncSession, client_id: str, ip: str) -> None:
    day = _today()
    await _bump(db, f"cid:{client_id}", day, -1)
    await _bump(db, f"ip:{ip}", day, -1)
    await db.commit()


# --------------------------------------------------------------- ownership


async def get_project(db: AsyncSession, project_id: int, client_id: str, *, writable: bool = False) -> Projects:
    project = await db.get(Projects, project_id)
    if not project:
        raise HTTPException(status_code=404, detail="项目不存在或已被删除")
    if project.is_seed:
        if writable:
            raise HTTPException(status_code=403, detail="种子示例为只读，请在首页发起新的生成")
        return project
    if project.owner_id != client_id:
        raise HTTPException(status_code=404, detail="项目不存在或不属于当前浏览器")
    return project


async def get_version(db: AsyncSession, project_id: int, version_id: int) -> Versions:
    version = await db.get(Versions, version_id)
    if not version or version.project_id != project_id:
        raise HTTPException(status_code=404, detail="版本不存在")
    return version


# ------------------------------------------------------------------- html


def check_size(html: str) -> int:
    size = len(html.encode("utf-8"))
    if size > MAX_HTML_BYTES:
        raise ValueError(f"生成的页面过大（{size / 1000:.1f}KB，超过 {MAX_HTML_BYTES // 1000}KB 上限），请简化需求后重试")
    return size


def _strip_fences(text: str) -> str:
    text = text.strip()
    text = re.sub(r"^```[a-zA-Z]*\s*", "", text)
    return re.sub(r"\s*```\s*$", "", text)


def extract_html(text: str) -> str:
    body = _strip_fences(text)
    lower = body.lower()
    start = lower.find("<!doctype")
    if start < 0:
        start = lower.find("<html")
    if start < 0:
        raise ValueError("模型没有返回有效的 HTML 文档，请重试")
    end = lower.rfind("</html>")
    if end < 0:
        raise ValueError("生成内容被截断（缺少 </html>），请重试或简化需求")
    return body[start : end + len("</html>")]


def extract_fragment(text: str) -> str:
    body = _strip_fences(text)
    start, end = body.find("<"), body.rfind(">")
    if start < 0 or end <= start:
        raise ValueError("模型没有返回有效的元素 HTML，请换个说法重试")
    fragment = body[start : end + 1]
    if len(fragment) > MAX_ELEMENT_CHARS * 2:
        raise ValueError("返回的元素过大，请把修改范围描述得更具体")
    return fragment


def extract_title(plan: str) -> Optional[str]:
    match = re.search(r"##\s*应用名称\s*\n+\s*([^\n]+)", plan)
    if not match:
        return None
    title = match.group(1).strip().strip("-*#：: ").strip()
    return title[:40] or None


# ----------------------------------------------------------------- records


async def create_version(
    db: AsyncSession,
    project: Projects,
    html: str,
    summary: str,
    source: str,
    parent_id: Optional[int],
) -> Versions:
    size = check_size(html)
    result = await db.execute(
        select(func.coalesce(func.max(Versions.version_no), 0)).where(Versions.project_id == project.id)
    )
    version = Versions(
        project_id=project.id,
        version_no=int(result.scalar_one() or 0) + 1,
        html=html,
        summary=summary[:200],
        source=source,
        size_bytes=size,
        parent_version_id=parent_id,
    )
    db.add(version)
    await db.flush()
    project.current_version_id = version.id
    project.status = "ready"
    return version


def add_message(
    db: AsyncSession,
    project_id: int,
    role: str,
    content: str,
    version_id: Optional[int] = None,
    meta: Optional[dict] = None,
) -> Messages:
    message = Messages(
        project_id=project_id,
        role=role,
        content=content,
        version_id=version_id,
        meta=json.dumps(meta, ensure_ascii=False) if meta else None,
    )
    db.add(message)
    return message


def _iso(value: Optional[datetime]) -> Optional[str]:
    return value.isoformat() if value else None


def project_dict(project: Projects) -> dict:
    return {
        "id": project.id,
        "title": project.title,
        "prompt": project.prompt,
        "plan": project.plan,
        "status": project.status or "pending",
        "is_seed": bool(project.is_seed),
        "current_version_id": project.current_version_id,
        "created_at": _iso(project.created_at),
        "updated_at": _iso(project.updated_at),
    }


def version_meta(version: Versions) -> dict:
    return {
        "id": version.id,
        "version_no": version.version_no,
        "summary": version.summary or "",
        "source": version.source or "",
        "size_bytes": version.size_bytes or 0,
        "parent_version_id": version.parent_version_id,
        "created_at": _iso(version.created_at),
    }


def message_dict(message: Messages) -> dict:
    meta: Any = None
    if message.meta:
        try:
            meta = json.loads(message.meta)
        except json.JSONDecodeError:
            meta = None
    return {
        "id": message.id,
        "role": message.role,
        "content": message.content,
        "version_id": message.version_id,
        "meta": meta,
        "created_at": _iso(message.created_at),
    }


# ------------------------------------------------------------------- seeds

SEEDS = [
    {
        "key": "pomodoro",
        "title": "番茄钟",
        "prompt": "做一个番茄钟：25 分钟专注、5 分钟休息，可以开始/暂停/重置，并统计今天完成了几个番茄。",
        "plan": "## 应用名称\n番茄钟\n## 核心功能\n- 专注 25 分钟 / 休息 5 分钟两种模式自动切换\n- 开始、暂停、重置\n- 统计今日完成的番茄数\n## 界面结构\n- 顶部模式切换\n- 中央环形倒计时\n- 底部操作按钮与今日统计\n## 交互与数据\n- 倒计时结束自动切换模式并计数\n- 今日统计存入 localStorage（不可用时退回内存）\n## 视觉风格\n- 白底、番茄红强调色、大号数字",
        "summary": "番茄钟：环形倒计时 + 今日统计",
        "qa": "结论：通过\n- 计划中的开始、暂停、重置与模式切换均已实现\n- 未捕获到运行时报错\n- localStorage 读写已用 try/catch 包裹，可在沙箱中运行",
    },
    {
        "key": "todo",
        "title": "待办清单",
        "prompt": "做一个待办清单：可以添加、勾选完成、删除任务，并按 全部/进行中/已完成 筛选。",
        "plan": "## 应用名称\n待办清单\n## 核心功能\n- 添加任务（回车或按钮）\n- 勾选完成、删除任务\n- 全部 / 进行中 / 已完成 筛选\n- 剩余数量统计、清除已完成\n## 界面结构\n- 标题与筛选标签\n- 输入行\n- 任务列表与底部统计\n## 交互与数据\n- 数据保存在 localStorage（不可用时退回内存）\n- 空列表时显示提示\n## 视觉风格\n- 简洁卡片，橙红色强调",
        "summary": "待办清单：增删改查 + 筛选",
        "qa": "结论：通过\n- 添加、完成、删除、筛选与清除已完成均已覆盖\n- 未捕获到运行时报错\n- 空状态有提示文案",
    },
    {
        "key": "snake",
        "title": "贪吃蛇小游戏",
        "prompt": "做一个贪吃蛇小游戏，方向键或 WASD 控制，有分数和最高分，可以调速度并重新开始。",
        "plan": "## 应用名称\n贪吃蛇小游戏\n## 核心功能\n- 方向键 / WASD / 屏幕按钮控制\n- 吃到食物变长加分，撞墙或自身结束\n- 最高分记录、速度选择、重新开始\n## 界面结构\n- 顶部分数栏\n- 左侧 Canvas 棋盘\n- 右侧操作说明与控制\n## 交互与数据\n- 最高分存入 localStorage（不可用时退回内存）\n- 空格暂停/继续\n## 视觉风格\n- 深色棋盘、绿色蛇身、红色食物",
        "summary": "贪吃蛇：Canvas 游戏 + 最高分",
        "qa": "结论：通过\n- 移动、进食、碰撞结束、重新开始均已实现\n- 未捕获到运行时报错\n- 提供屏幕方向按钮，移动端也能操作",
    },
]


async def ensure_seeds(db: AsyncSession) -> None:
    async def has_seeds() -> bool:
        count = await db.scalar(select(func.count()).select_from(Projects).where(Projects.owner_id == SEED_OWNER))
        return bool(count)

    if await has_seeds():
        return
    async with _seed_lock:
        if await has_seeds():
            return
        for seed in SEEDS:
            html = (_SEED_DIR / f"{seed['key']}.html").read_text(encoding="utf-8")
            project = Projects(
                owner_id=SEED_OWNER,
                title=seed["title"],
                prompt=seed["prompt"],
                plan=seed["plan"],
                is_seed=True,
                status="ready",
            )
            db.add(project)
            await db.flush()
            add_message(db, project.id, "user", seed["prompt"])
            add_message(db, project.id, "planner", seed["plan"])
            version = await create_version(db, project, html, seed["summary"], "seed", None)
            add_message(
                db,
                project.id,
                "engineer",
                f"已生成 v1 · {version.size_bytes / 1000:.1f}KB 单文件 HTML",
                version.id,
                {"bytes": version.size_bytes, "mode": "create"},
            )
            add_message(db, project.id, "qa", seed["qa"], version.id, {"passed": True, "errors": []})
        await db.commit()
