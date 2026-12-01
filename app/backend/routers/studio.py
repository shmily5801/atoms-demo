"""Atoms-Demo studio API: plan -> codegen -> QA pipeline, iterative edits and versions."""

import asyncio
import difflib
import json
import logging
import time
from contextlib import suppress
from dataclasses import dataclass, field
from typing import AsyncGenerator, AsyncIterator, Optional

from core.database import db_manager, get_db
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from models.messages import Messages
from models.projects import Projects
from models.versions import Versions
from pydantic import BaseModel, Field
from routers.aihub import extract_error_message
from services import studio_ai
from services.studio import (
    MAX_BRAINSTORM_ROUNDS,
    MAX_BRIEF_CHARS,
    MAX_ELEMENT_CHARS,
    MAX_INSTRUCTION_CHARS,
    MAX_PROMPT_CHARS,
    SEED_OWNER,
    add_message,
    client_ip,
    consume_quota,
    create_version,
    ensure_seeds,
    extract_fragment,
    extract_html,
    extract_title,
    get_project,
    get_quota,
    get_version,
    message_dict,
    project_dict,
    refund_quota,
    validate_client_id,
    version_meta,
)
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/studio", tags=["studio"])

SSE_HEADERS = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}


# ----------------------------------------------------------------- schemas


class CreateBody(BaseModel):
    client_id: str
    prompt: str


class PlanBody(BaseModel):
    client_id: str
    prompt: Optional[str] = None
    project_id: Optional[int] = None
    run_id: Optional[str] = None


class StopBody(BaseModel):
    client_id: str
    run_id: str


class ChangesBody(BaseModel):
    client_id: str
    project_id: int
    version_id: int


class BrainstormBody(BaseModel):
    client_id: str
    project_id: int
    answer: Optional[str] = None
    start: bool = False
    finish: bool = False


class CodegenBody(BaseModel):
    client_id: str
    project_id: int
    run_id: Optional[str] = None


class EditBody(BaseModel):
    client_id: str
    project_id: int
    base_version_id: int
    instruction: str
    run_id: Optional[str] = None


class ElementEditBody(EditBody):
    selector: str
    element_html: str


class SaveVersionBody(BaseModel):
    client_id: str
    project_id: int
    base_version_id: int
    html: str
    selector: str


class QaBody(BaseModel):
    client_id: str
    project_id: int
    version_id: int
    runtime_errors: list[str] = Field(default_factory=list)


class RollbackBody(BaseModel):
    client_id: str
    version_id: int


# ----------------------------------------------------------------- helpers


def _sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _friendly(error: Exception) -> str:
    if isinstance(error, asyncio.TimeoutError):
        return "AI 响应超时，请稍后重试，或把需求描述得更简单一些"
    if isinstance(error, ValueError):
        message = str(error)
        if "AI service not configured" in message:
            return "AI 服务未配置，暂时无法生成"
        return message
    return f"AI 服务暂时不可用：{extract_error_message(error)[:200]}"


class _Stopped(Exception):
    """Raised inside a generation stream when the user pressed stop."""


@dataclass
class _Run:
    """A stoppable generation request. Stopping never saves a partial version.

    `handled` is claimed exactly once by whoever finishes the run first: a successful save, an error,
    an explicit /stop, or a client disconnect.
    """

    id: str
    cid: str
    pid: int
    notice: str
    status: Optional[str]
    refund: Optional[tuple[str, str]]
    event: asyncio.Event = field(default_factory=asyncio.Event)
    handled: bool = False


RUNS: dict[str, _Run] = {}
_BACKGROUND: set[asyncio.Task] = set()
REFUNDED = "，本次额度已退还"


def _register(
    run_id: Optional[str], cid: str, pid: int, notice: str, status: Optional[str], refund: Optional[tuple[str, str]]
) -> Optional[_Run]:
    run_id = (run_id or "").strip()[:64]
    if not run_id:
        return None
    run = _Run(run_id, cid, pid, notice, status, refund)
    RUNS[run_id] = run
    return run


def _claim(run: Optional[_Run]) -> bool:
    if run is None:
        return True
    if run.handled:
        return False
    run.handled = True
    return True


async def _record_stop(run: _Run) -> None:
    await _record_failure(run.pid, run.notice, run.status, run.refund, {"stopped": True})


def _stopped_or_claim(run: Optional[_Run], exc: Exception) -> bool:
    """True when the run ended because of a stop; otherwise claims the run for error handling."""
    if isinstance(exc, _Stopped) or (run is not None and run.event.is_set()):
        return run is not None
    if run is not None and not _claim(run):
        return True
    return False


def _release(run: Optional[_Run], finished: bool) -> None:
    """Called when a stream generator exits; an unfinished exit means the client aborted the request."""
    if not run:
        return
    RUNS.pop(run.id, None)
    if not finished and _claim(run):
        run.event.set()
        task = asyncio.create_task(_record_stop(run))
        _BACKGROUND.add(task)
        task.add_done_callback(_BACKGROUND.discard)


async def _guarded(
    gen: AsyncGenerator[str, None], idle: float, total: float, run: Optional[_Run] = None
) -> AsyncIterator[str]:
    """Yield chunks with idle/total timeouts; a stop request closes the upstream model stream immediately."""
    start = time.monotonic()
    iterator = gen.__aiter__()
    try:
        while True:
            remaining = total - (time.monotonic() - start)
            if remaining <= 0:
                raise asyncio.TimeoutError()
            next_task = asyncio.ensure_future(iterator.__anext__())
            waits: set[asyncio.Future] = {next_task}
            stop_task = asyncio.ensure_future(run.event.wait()) if run else None
            if stop_task:
                waits.add(stop_task)
            try:
                done, _ = await asyncio.wait(waits, timeout=min(idle, remaining), return_when=asyncio.FIRST_COMPLETED)
            finally:
                if stop_task:
                    stop_task.cancel()
            if next_task not in done:
                next_task.cancel()
                with suppress(BaseException):
                    await next_task
                if run and run.event.is_set():
                    raise _Stopped()
                raise asyncio.TimeoutError()
            try:
                chunk = next_task.result()
            except StopAsyncIteration:
                return
            if run and run.event.is_set():
                raise _Stopped()
            yield chunk
    finally:
        with suppress(BaseException):
            await gen.aclose()


class _Timer:
    def __init__(self) -> None:
        self.start = time.monotonic()
        self.first: Optional[int] = None

    def mark(self) -> None:
        if self.first is None:
            self.first = self.elapsed()

    def elapsed(self) -> int:
        return int((time.monotonic() - self.start) * 1000)


def _text(value: str, limit: int, empty: str, too_long: str) -> str:
    value = (value or "").strip()
    if not value:
        raise HTTPException(status_code=400, detail=empty)
    if len(value) > limit:
        raise HTTPException(status_code=400, detail=too_long)
    return value


async def _record_failure(
    pid: int, detail: str, status: Optional[str], refund: Optional[tuple[str, str]], meta: Optional[dict] = None
) -> None:
    try:
        async with db_manager.session() as session:
            project = await session.get(Projects, pid)
            if project and status:
                project.status = status
            add_message(session, pid, "system", detail, meta=meta)
            await session.commit()
            if refund:
                await refund_quota(session, *refund)
    except Exception as exc:  # pragma: no cover - best effort bookkeeping
        logger.error("Failed to record studio failure: %s", exc)


async def _save_version(
    pid: int, html: str, summary: str, source: str, parent_id: Optional[int], note: str, meta: dict
) -> dict:
    async with db_manager.session() as session:
        project = await session.get(Projects, pid)
        if not project:
            raise ValueError("项目已不存在")
        version = await create_version(session, project, html, summary, source, parent_id)
        meta = {**meta, "bytes": version.size_bytes}
        message = add_message(
            session,
            pid,
            "engineer",
            f"{note} v{version.version_no} · {version.size_bytes / 1000:.1f}KB",
            version.id,
            meta,
        )
        await session.commit()
        return {
            "project": project_dict(project),
            "version": version_meta(version),
            "html": html,
            "message": message_dict(message),
        }


def _stream(gen: AsyncGenerator[str, None]) -> StreamingResponse:
    return StreamingResponse(gen, media_type="text/event-stream", headers=SSE_HEADERS)


# -------------------------------------------------------------- read APIs


@router.get("/bootstrap")
async def bootstrap(request: Request, client_id: str = Query(...), db: AsyncSession = Depends(get_db)):
    cid = validate_client_id(client_id)
    await ensure_seeds(db)
    quota = await get_quota(db, cid, client_ip(request))

    seed_rows = (
        await db.execute(select(Projects).where(Projects.owner_id == SEED_OWNER).order_by(Projects.id))
    ).scalars().all()
    version_ids = [p.current_version_id for p in seed_rows if p.current_version_id]
    html_by_id = {}
    if version_ids:
        rows = (await db.execute(select(Versions.id, Versions.html).where(Versions.id.in_(version_ids)))).all()
        html_by_id = {row.id: row.html for row in rows}
    seeds = [{**project_dict(p), "html": html_by_id.get(p.current_version_id, "")} for p in seed_rows]

    mine = (
        await db.execute(
            select(Projects).where(Projects.owner_id == cid).order_by(Projects.updated_at.desc()).limit(50)
        )
    ).scalars().all()
    return {"quota": quota, "seeds": seeds, "projects": [project_dict(p) for p in mine]}


@router.get("/quota")
async def quota(request: Request, client_id: str = Query(...), db: AsyncSession = Depends(get_db)):
    return await get_quota(db, validate_client_id(client_id), client_ip(request))


@router.get("/projects/{project_id}")
async def project_detail(project_id: int, client_id: str = Query(...), db: AsyncSession = Depends(get_db)):
    project = await get_project(db, project_id, validate_client_id(client_id))
    messages = (
        await db.execute(select(Messages).where(Messages.project_id == project_id).order_by(Messages.id))
    ).scalars().all()
    versions = (
        await db.execute(select(Versions).where(Versions.project_id == project_id).order_by(Versions.version_no))
    ).scalars().all()
    current = next((v for v in versions if v.id == project.current_version_id), None)
    return {
        "project": project_dict(project),
        "messages": [message_dict(m) for m in messages],
        "versions": [version_meta(v) for v in versions],
        "current_html": current.html if current else None,
    }


@router.get("/projects/{project_id}/versions/{version_id}")
async def version_detail(
    project_id: int, version_id: int, client_id: str = Query(...), db: AsyncSession = Depends(get_db)
):
    await get_project(db, project_id, validate_client_id(client_id))
    version = await get_version(db, project_id, version_id)
    return {"version": version_meta(version), "html": version.html}


# --------------------------------------------------------- generation APIs


@router.post("/projects")
async def create_project(body: CreateBody, request: Request, db: AsyncSession = Depends(get_db)):
    """Create a project that waits for the user's choice: brainstorm first or generate directly."""
    cid = validate_client_id(body.client_id)
    prompt = _text(body.prompt, MAX_PROMPT_CHARS, "请先描述你想要的应用", f"需求描述请控制在 {MAX_PROMPT_CHARS} 字以内")
    quota_state = await get_quota(db, cid, client_ip(request))
    if quota_state["remaining"] <= 0:
        raise HTTPException(status_code=429, detail="今日生成额度已用完，请明天再来；种子示例仍可免费查看。")
    project = Projects(owner_id=cid, title=prompt[:20], prompt=prompt, is_seed=False, status="choosing")
    db.add(project)
    await db.flush()
    message = add_message(db, project.id, "user", prompt)
    await db.commit()
    return {"project": project_dict(project), "message": message_dict(message)}


def _meta(message: Messages) -> dict:
    if not message.meta:
        return {}
    try:
        value = json.loads(message.meta)
    except json.JSONDecodeError:
        return {}
    return value if isinstance(value, dict) else {}


@router.post("/brainstorm")
async def brainstorm(body: BrainstormBody, request: Request, db: AsyncSession = Depends(get_db)):
    cid = validate_client_id(body.client_id)
    project = await get_project(db, body.project_id, cid, writable=True)
    if project.plan or project.status not in ("choosing", "brainstorming"):
        raise HTTPException(status_code=409, detail="该项目已进入生成阶段，不能再头脑风暴")
    answer = (body.answer or "").strip()
    if len(answer) > MAX_INSTRUCTION_CHARS:
        raise HTTPException(status_code=400, detail=f"回答请控制在 {MAX_INSTRUCTION_CHARS} 字以内")
    ip = client_ip(request)
    await consume_quota(db, cid, ip)

    pid = project.id
    if body.start and project.status == "choosing":
        add_message(db, pid, "user", "一起头脑风暴", meta={"mode": "choice"})
    if answer:
        add_message(db, pid, "user", answer, meta={"mode": "brainstorm"})
    if body.finish:
        add_message(db, pid, "user", "够了，开始生成", meta={"mode": "brainstorm", "finish": True})
    project.status = "brainstorming"
    await db.commit()

    rows = (await db.execute(select(Messages).where(Messages.project_id == pid).order_by(Messages.id))).scalars().all()
    history: list[tuple[str, str]] = []
    rounds, force, seen_first = 0, body.finish, False
    for row in rows:
        meta = _meta(row)
        if row.role == "user":
            if meta.get("mode") == "choice":
                continue
            content = row.content if seen_first else f"我的初步想法：{row.content}"
            seen_first = True
            history.append(("user", content))
            force = bool(meta.get("finish")) or body.finish
        elif row.role == "brainstormer":
            history.append(("assistant", row.content))
            rounds += meta.get("kind") == "questions"
            force = body.finish
    force = force or rounds >= MAX_BRAINSTORM_ROUNDS
    await db.commit()

    try:
        result = await asyncio.wait_for(studio_ai.brainstorm(history, force), timeout=60)
    except Exception as exc:
        detail = _friendly(exc)
        logger.warning("brainstorm failed: %s", exc)
        await _record_failure(pid, f"头脑风暴失败：{detail}（本次不消耗额度）", None, (cid, ip))
        raise HTTPException(status_code=502, detail=detail) from exc

    async with db_manager.session() as session:
        message = add_message(session, pid, "brainstormer", result["content"], meta=result["meta"])
        await session.commit()
        return {"message": message_dict(message)}


@router.post("/plan")
async def plan(body: PlanBody, request: Request, db: AsyncSession = Depends(get_db)):
    cid = validate_client_id(body.client_id)
    ip = client_ip(request)
    user_message = None
    if body.project_id is not None:
        project = await get_project(db, body.project_id, cid, writable=True)
        if project.plan:
            raise HTTPException(status_code=409, detail="该项目已完成规划，请通过对话继续修改")
        brief = (body.prompt or "").strip()
        if len(brief) > MAX_BRIEF_CHARS:
            raise HTTPException(status_code=400, detail=f"需求摘要请控制在 {MAX_BRIEF_CHARS} 字以内")
        previous_status = project.status
        await consume_quota(db, cid, ip)
        if brief:
            project.prompt = brief
            user_message = add_message(db, project.id, "user", brief, meta={"mode": "brief"})
        elif previous_status == "choosing":
            user_message = add_message(db, project.id, "user", "直接生成", meta={"mode": "choice"})
        project.status = "planning"
    else:
        prompt_text = _text(
            body.prompt or "", MAX_PROMPT_CHARS, "请先描述你想要的应用", f"需求描述请控制在 {MAX_PROMPT_CHARS} 字以内"
        )
        await consume_quota(db, cid, ip)
        project = Projects(owner_id=cid, title=prompt_text[:20], prompt=prompt_text, is_seed=False, status="planning")
        db.add(project)
        await db.flush()
        user_message = add_message(db, project.id, "user", prompt_text)
    await db.commit()
    pid, prompt = project.id, project.prompt
    meta_payload = {
        "project": project_dict(project),
        "message": message_dict(user_message) if user_message else None,
    }
    run = _register(body.run_id, cid, pid, f"已停止规划：未保存实现计划{REFUNDED}。", "failed", (cid, ip))

    async def events() -> AsyncGenerator[str, None]:
        finished = False
        timer, parts = _Timer(), []
        try:
            yield _sse("meta", meta_payload)
            async for chunk in _guarded(studio_ai.stream_plan(prompt), idle=30, total=60, run=run):
                timer.mark()
                parts.append(chunk)
                yield _sse("chunk", {"text": chunk})
            plan_text = "".join(parts).strip()
            if not plan_text:
                raise ValueError("Planner 没有返回内容，请重试")
            if not _claim(run):
                raise _Stopped()
            async with db_manager.session() as session:
                row = await session.get(Projects, pid)
                row.plan = plan_text
                row.title = extract_title(plan_text) or prompt[:20]
                row.status = "planned"
                message = add_message(
                    session, pid, "planner", plan_text,
                    meta={"first_token_ms": timer.first, "total_ms": timer.elapsed()},
                )
                await session.commit()
                done = {"project": project_dict(row), "message": message_dict(message)}
            finished = True
            yield _sse("done", done)
        except Exception as exc:
            finished = True
            if _stopped_or_claim(run, exc):
                yield _sse("stopped", {"detail": run.notice})
            else:
                detail = _friendly(exc)
                logger.warning("plan failed: %s", exc)
                await _record_failure(pid, f"规划失败：{detail}", "failed", (cid, ip))
                yield _sse("error", {"detail": detail})
        finally:
            _release(run, finished)

    return _stream(events())


@router.post("/codegen")
async def codegen(body: CodegenBody, db: AsyncSession = Depends(get_db)):
    cid = validate_client_id(body.client_id)
    project = await get_project(db, body.project_id, cid, writable=True)
    if project.current_version_id:
        raise HTTPException(status_code=409, detail="该项目已生成过代码，请通过对话继续修改")
    if not project.plan:
        raise HTTPException(status_code=409, detail="缺少实现计划，请重新发起生成")
    pid, prompt, plan_text = project.id, project.prompt, project.plan
    project.status = "coding"
    await db.commit()
    run = _register(
        body.run_id, cid, pid,
        "已停止代码生成：未保存半成品版本；实现计划已保留，重新生成代码不再消耗额度。", "planned", None,
    )

    async def events() -> AsyncGenerator[str, None]:
        finished = False
        timer, parts = _Timer(), []
        try:
            async for chunk in _guarded(studio_ai.stream_create(prompt, plan_text), idle=40, total=150, run=run):
                timer.mark()
                parts.append(chunk)
                yield _sse("chunk", {"text": chunk})
            html = extract_html("".join(parts))
            if not _claim(run):
                raise _Stopped()
            result = await _save_version(
                pid, html, "初版", "create", None, "已生成",
                {"mode": "create", "first_token_ms": timer.first, "total_ms": timer.elapsed()},
            )
            finished = True
            yield _sse("done", result)
        except Exception as exc:
            finished = True
            if _stopped_or_claim(run, exc):
                yield _sse("stopped", {"detail": run.notice})
            else:
                detail = _friendly(exc)
                logger.warning("codegen failed: %s", exc)
                await _record_failure(pid, f"代码生成失败：{detail}", "planned", None)
                yield _sse("error", {"detail": detail})
        finally:
            _release(run, finished)

    return _stream(events())


@router.post("/edit")
async def edit(body: EditBody, request: Request, db: AsyncSession = Depends(get_db)):
    cid = validate_client_id(body.client_id)
    instruction = _text(
        body.instruction, MAX_INSTRUCTION_CHARS, "请输入修改要求", f"修改要求请控制在 {MAX_INSTRUCTION_CHARS} 字以内"
    )
    project = await get_project(db, body.project_id, cid, writable=True)
    base = await get_version(db, project.id, body.base_version_id)
    pid, base_id, base_no, base_html = project.id, base.id, base.version_no, base.html
    ip = client_ip(request)
    await consume_quota(db, cid, ip)
    user_message = add_message(db, pid, "user", instruction, meta={"base_version_no": base_no, "mode": "edit"})
    await db.commit()
    meta_payload = {"message": message_dict(user_message)}
    run = _register(body.run_id, cid, pid, f"已停止修改：未保存半成品版本，仍停留在 v{base_no}{REFUNDED}。", None, (cid, ip))

    async def events() -> AsyncGenerator[str, None]:
        finished = False
        timer, parts = _Timer(), []
        try:
            yield _sse("meta", meta_payload)
            async for chunk in _guarded(studio_ai.stream_edit(base_html, instruction), idle=40, total=150, run=run):
                timer.mark()
                parts.append(chunk)
                yield _sse("chunk", {"text": chunk})
            html = extract_html("".join(parts))
            if not _claim(run):
                raise _Stopped()
            result = await _save_version(
                pid, html, instruction[:60], "edit", base_id, f"基于 v{base_no} 修改，生成",
                {"mode": "edit", "first_token_ms": timer.first, "total_ms": timer.elapsed()},
            )
            finished = True
            yield _sse("done", result)
        except Exception as exc:
            finished = True
            if _stopped_or_claim(run, exc):
                yield _sse("stopped", {"detail": run.notice})
            else:
                detail = _friendly(exc)
                logger.warning("edit failed: %s", exc)
                await _record_failure(pid, f"修改失败：{detail}（本次不消耗额度）", None, (cid, ip))
                yield _sse("error", {"detail": detail})
        finally:
            _release(run, finished)

    return _stream(events())


@router.post("/element-edit")
async def element_edit(body: ElementEditBody, request: Request, db: AsyncSession = Depends(get_db)):
    cid = validate_client_id(body.client_id)
    instruction = _text(
        body.instruction, MAX_INSTRUCTION_CHARS, "请输入对该元素的修改要求", f"修改要求请控制在 {MAX_INSTRUCTION_CHARS} 字以内"
    )
    selector = _text(body.selector, 600, "缺少元素选择器", "元素选择器过长")
    element_html = _text(body.element_html, MAX_ELEMENT_CHARS, "缺少元素内容", "所选元素过大，请选择更小的元素")
    project = await get_project(db, body.project_id, cid, writable=True)
    base = await get_version(db, project.id, body.base_version_id)
    pid, base_no, base_html = project.id, base.version_no, base.html
    ip = client_ip(request)
    await consume_quota(db, cid, ip)
    user_message = add_message(
        db, pid, "user", instruction, meta={"base_version_no": base_no, "mode": "element", "selector": selector}
    )
    await db.commit()
    meta_payload = {"message": message_dict(user_message)}
    run = _register(
        body.run_id, cid, pid, f"已停止元素修改：未保存半成品版本，仍停留在 v{base_no}{REFUNDED}。", None, (cid, ip)
    )

    async def events() -> AsyncGenerator[str, None]:
        finished = False
        timer, parts = _Timer(), []
        try:
            yield _sse("meta", meta_payload)
            stream = studio_ai.stream_element(base_html, selector, element_html, instruction)
            async for chunk in _guarded(stream, idle=30, total=90, run=run):
                timer.mark()
                parts.append(chunk)
                yield _sse("chunk", {"text": chunk})
            fragment = extract_fragment("".join(parts))
            if not _claim(run):
                raise _Stopped()
            finished = True
            yield _sse("done", {"fragment": fragment, "first_token_ms": timer.first, "total_ms": timer.elapsed()})
        except Exception as exc:
            finished = True
            if _stopped_or_claim(run, exc):
                yield _sse("stopped", {"detail": run.notice})
            else:
                detail = _friendly(exc)
                logger.warning("element edit failed: %s", exc)
                await _record_failure(pid, f"元素修改失败：{detail}（本次不消耗额度）", None, (cid, ip))
                yield _sse("error", {"detail": detail})
        finally:
            _release(run, finished)

    return _stream(events())


@router.post("/stop")
async def stop(body: StopBody):
    """Stop a running generation: closes the model stream, saves nothing and refunds quota when applicable."""
    cid = validate_client_id(body.client_id)
    run = RUNS.get((body.run_id or "").strip()[:64])
    if not run or run.cid != cid:
        return {"stopped": False, "detail": "该任务已结束"}
    if not _claim(run):
        return {"stopped": False, "detail": "该任务已结束"}
    run.event.set()
    await _record_stop(run)
    return {"stopped": True, "detail": run.notice}


MAX_DIFF_CHARS = 12000


def _diff(old: str, new: str) -> tuple[str, int, int]:
    lines = list(difflib.unified_diff(old.splitlines(), new.splitlines(), "旧版本", "新版本", n=1, lineterm=""))
    added = sum(1 for line in lines if line.startswith("+") and not line.startswith("+++"))
    removed = sum(1 for line in lines if line.startswith("-") and not line.startswith("---"))
    text = "\n".join(lines)
    if len(text) > MAX_DIFF_CHARS:
        text = text[:MAX_DIFF_CHARS] + "\n…（diff 过长，已截断）"
    return text, added, removed


@router.post("/changes")
async def changes(body: ChangesBody, db: AsyncSession = Depends(get_db)):
    """Summarize what an edit/element version actually changed vs. its parent, stored on the version's message."""
    cid = validate_client_id(body.client_id)
    project = await get_project(db, body.project_id, cid, writable=True)
    version = await get_version(db, project.id, body.version_id)
    if version.source not in ("edit", "element") or not version.parent_version_id:
        raise HTTPException(status_code=400, detail="只有对话修改和元素编辑的版本才有变更摘要")
    message = (
        await db.execute(
            select(Messages)
            .where(Messages.project_id == project.id, Messages.version_id == version.id, Messages.role == "engineer")
            .order_by(Messages.id)
        )
    ).scalars().first()
    if not message:
        raise HTTPException(status_code=404, detail="找不到该版本的生成记录")
    meta = _meta(message)
    if meta.get("changes"):
        return {"message": message_dict(message)}
    parent = await get_version(db, project.id, version.parent_version_id)
    user_row = (
        await db.execute(
            select(Messages)
            .where(Messages.project_id == project.id, Messages.role == "user", Messages.id < message.id)
            .order_by(Messages.id.desc())
        )
    ).scalars().first()
    instruction = user_row.content if user_row else ""
    old_html, new_html = parent.html, version.html
    await db.commit()

    diff_text, added, removed = _diff(old_html, new_html)
    auto = True
    if not diff_text:
        items = ["代码没有实际变化"]
    else:
        try:
            items = await asyncio.wait_for(studio_ai.summarize_changes(diff_text, instruction), timeout=40)
        except Exception as exc:
            logger.warning("change summary failed: %s", exc)
            items, auto = [f"新增 {added} 行、删除 {removed} 行（自动摘要暂不可用）"], False

    async with db_manager.session() as session:
        row = await session.get(Messages, message.id)
        row_meta = _meta(row)
        row_meta["changes"] = {"items": items, "added": added, "removed": removed, "auto": auto}
        row.meta = json.dumps(row_meta, ensure_ascii=False)
        await session.commit()
        return {"message": message_dict(row)}


@router.post("/element-commit")
async def element_commit(body: SaveVersionBody, db: AsyncSession = Depends(get_db)):
    cid = validate_client_id(body.client_id)
    project = await get_project(db, body.project_id, cid, writable=True)
    base = await get_version(db, project.id, body.base_version_id)
    pid, base_id, base_no = project.id, base.id, base.version_no
    await db.commit()
    try:
        html = extract_html(body.html)
        return await _save_version(
            pid, html, f"元素修改 {body.selector[:40]}", "element", base_id,
            f"已修改元素 {body.selector[:80]}（基于 v{base_no}），生成", {"mode": "element", "selector": body.selector},
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/projects/{project_id}/rollback")
async def rollback(project_id: int, body: RollbackBody, db: AsyncSession = Depends(get_db)):
    cid = validate_client_id(body.client_id)
    project = await get_project(db, project_id, cid, writable=True)
    target = await get_version(db, project.id, body.version_id)
    pid, target_id, target_no, html = project.id, target.id, target.version_no, target.html
    await db.commit()
    return await _save_version(
        pid, html, f"回滚到 v{target_no}", "rollback", target_id, f"已回滚到 v{target_no} 的内容，生成",
        {"mode": "rollback", "target_version_no": target_no},
    )


@router.post("/qa")
async def qa(body: QaBody, db: AsyncSession = Depends(get_db)):
    cid = validate_client_id(body.client_id)
    project = await get_project(db, body.project_id, cid, writable=True)
    version = await get_version(db, project.id, body.version_id)
    pid, plan_text, html, version_no = project.id, project.plan or "", version.html, version.version_no
    await db.commit()

    errors = [str(e)[:300] for e in body.runtime_errors[:10]]
    try:
        report = await asyncio.wait_for(studio_ai.review(plan_text, html, errors), timeout=45)
        if not report:
            raise ValueError("QA 没有返回内容")
        passed = "结论：通过" in report and not errors
    except Exception as exc:
        logger.warning("qa failed: %s", exc)
        error_lines = "\n".join(f"- 运行时报错：{e}" for e in errors) or "- 未捕获到运行时报错"
        report = f"结论：未完成检查\n- AI 检查暂不可用（{_friendly(exc)}）\n{error_lines}"
        passed = None

    async with db_manager.session() as session:
        message = add_message(
            session, pid, "qa", report, body.version_id,
            {"passed": passed, "errors": errors, "version_no": version_no},
        )
        await session.commit()
        return {"message": message_dict(message)}
