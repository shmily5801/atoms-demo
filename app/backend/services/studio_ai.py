"""Prompt builders and model calls for the Brainstormer / Planner / Engineer / QA agents."""

import json
import re
from typing import AsyncGenerator

from schemas.aihub import ChatMessage, GenTxtRequest
from services.aihub import AIHubService

CHANGES_MODEL = "deepseek-v4-flash"
BRAINSTORM_MODEL = "deepseek-v4-flash"
PLANNER_MODEL = "deepseek-v4-flash"
ENGINEER_MODEL = "deepseek-v4-pro"
QA_MODEL = "deepseek-v4-flash"

PLANNER_SYSTEM = """你是 Atoms-Demo 的 Planner。根据用户需求，为一个单文件 HTML 网页应用写简洁的实现计划。
只输出 Markdown，严格包含以下小节：
## 应用名称
（一行，不超过 12 个字）
## 核心功能
（3-6 条）
## 界面结构
（2-4 条）
## 交互与数据
（2-4 条；数据只能存在内存或 localStorage，不得依赖后端、登录或外部 API）
## 视觉风格
（1-2 条）
总长度不超过 350 字，不要写代码，不要寒暄。界面语言默认中文，除非用户另有要求。"""

ENGINEER_RULES = """硬性规则：
1. 只输出一个完整的 HTML 文档，以 <!DOCTYPE html> 开头、</html> 结尾；不要 Markdown 代码块，不要任何解释文字。
2. 所有 CSS 写在 <style> 中、所有 JS 写在 <script> 中；禁止引用任何外部资源（CDN、字体、图片链接、接口）。图形用内联 SVG、emoji 或 CSS 绘制。
3. 体积目标 15-20KB，绝对不得超过 40KB；代码紧凑但可读。
4. 页面运行在 sandbox="allow-scripts allow-forms" 的 iframe 中（没有同源权限）：
   - localStorage/sessionStorage 访问必须包在 try/catch 中，失败时退回内存存储；
   - 禁止使用 alert/confirm/prompt、window.open、页面跳转；需要提示时用页面内的 UI；
   - 表单提交必须 preventDefault。
5. 必须响应式，移动端可用；功能完整可交互，不能留 TODO 或占位按钮。
6. 默认使用中文界面文案。"""

ENGINEER_CREATE_SYSTEM = f"你是 Atoms-Demo 的 Engineer，负责把实现计划写成可直接运行的单文件 HTML 网页应用。\n{ENGINEER_RULES}"

ENGINEER_EDIT_SYSTEM = (
    "你是 Atoms-Demo 的 Engineer，负责按用户的修改要求迭代现有的单文件 HTML 应用。"
    "只改动与要求相关的部分，其余代码保持原样。\n" + ENGINEER_RULES
)

ENGINEER_ELEMENT_SYSTEM = """你是 Atoms-Demo 的 Engineer，负责对页面中的单个元素做精确修改。
规则：
1. 只输出修改后的“这一个元素”的完整 outerHTML（一个根元素），不要输出页面其他部分，不要 Markdown 代码块，不要解释。
2. 除非修改要求明确需要，否则保持原标签名、id、class 和 data-* 属性不变，以免破坏页面脚本对该元素的引用。
3. 样式调整优先使用元素上的 style 属性；不要引入外部资源。
4. 不要在元素内新增 <script>。"""

QA_SYSTEM = """你是 Atoms-Demo 的 QA。根据实现计划、HTML 代码和浏览器运行时捕获的报错，给出简短检查报告。
输出纯文本，格式严格如下：
第一行：「结论：通过」或「结论：有问题」（只要存在运行时报错或明显缺失计划中的功能，就写“有问题”）
随后 2-4 行，每行以「- 」开头，说明功能覆盖情况、报错的可能原因和修改建议。
你只做提示，不要输出代码；总长度不超过 220 字。"""


BRAINSTORM_FORMAT = (
    '追问时：{"done": false, "reply": "1-2 句回应，可含一个具体创意建议", '
    '"questions": [{"question": "问题", "options": ["候选1", "候选2", "候选3"], "multi": false}]}\n'
    '收束时：{"done": true, "reply": "一句话说明", "summary": {"name": "应用名称（≤12字）", '
    '"target_users": "目标用户与使用场景", "core_features": ["3-6 条核心功能"], "style": "视觉风格", '
    '"scope": ["1-4 条范围与约束"], "ideas": ["0-3 条创意亮点"]}}'
)

BRAINSTORM_SYSTEM = f"""你是 Atoms-Demo 的 Brainstormer，用 grill me 的方式帮助用户把模糊的创意想清楚，最终产出可交给 Planner 的需求摘要。
最终产物是单文件 HTML 网页应用：纯前端，不能有后端、登录或外部 API，数据只能存在内存或 localStorage。
每一轮：
- 先用 1-2 句话回应用户上一轮的回答；可以主动提出一个具体的创意建议。
- 再提出 1-3 个最关键、尚未明确的问题，优先级：目标用户与使用场景 > 核心玩法/功能 > 视觉风格 > 范围取舍。
- 每个问题给 2-4 个具体、互斥的候选答案（每个不超过 16 字）；确实适合多选的问题把 multi 设为 true。用户也可以自由回答。
- 不要重复已经回答过的问题。
信息足够时（通常 2-3 轮），或收到收束指令时，直接收束并输出需求摘要。
只输出 JSON，不要代码块，不要其他文字，全部使用中文。格式：
{BRAINSTORM_FORMAT}"""

CHANGES_SYSTEM = """你是 Atoms-Demo 的变更摘要助手。根据同一网页新旧两个版本 HTML 的 unified diff，概括本次实际发生的改动。
只输出 JSON，不要代码块，不要其他文字：{"items": ["改动1", "改动2"]}
规则：
- 1-6 项，每项不超过 14 个字，用面向用户的说法，例如「按钮改为橙色」「标题改为“今日待办”」「新增页脚」。
- 只描述 diff 中真实存在的改动，不要猜测；纯格式化、空白或属性引号变化不算改动。
- 按重要性排序，全部使用中文。"""

FORCE_SUMMARY_NOTE = "（系统指令：信息收集到此为止。请基于以上全部对话直接收束，输出 done=true 的需求摘要，不要再提问。）"


def _json_block(text: str) -> str:
    text = text.strip()
    fenced = re.search(r"```(?:json)?\s*(.*?)```", text, re.DOTALL)
    if fenced:
        text = fenced.group(1).strip()
    start, end = text.find("{"), text.rfind("}")
    return text[start : end + 1] if start >= 0 and end > start else text


def _str_list(value, field: str, low: int, high: int, item_limit: int = 120) -> list[str]:
    if isinstance(value, str):
        value = [value] if value.strip() else []
    if value is None:
        value = []
    if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
        raise ValueError(f"{field} 必须是字符串数组")
    items = [v.strip()[:item_limit] for v in value if v.strip()]
    if not low <= len(items) <= high:
        raise ValueError(f"{field} 需要 {low}-{high} 项")
    return items


def _summary_markdown(summary: dict) -> str:
    name = summary.get("name")
    if not isinstance(name, str) or not name.strip():
        raise ValueError("summary.name 不能为空")
    features = _str_list(summary.get("core_features"), "summary.core_features", 1, 8)
    scope = _str_list(summary.get("scope"), "summary.scope", 0, 6)
    ideas = _str_list(summary.get("ideas"), "summary.ideas", 0, 5)
    users = summary.get("target_users") if isinstance(summary.get("target_users"), str) else ""
    style = summary.get("style") if isinstance(summary.get("style"), str) else ""
    parts = [f"## 应用名称\n{name.strip()[:24]}"]
    if users.strip():
        parts.append(f"## 目标用户\n{users.strip()}")
    parts.append("## 核心功能\n" + "\n".join(f"- {f}" for f in features))
    if style.strip():
        parts.append(f"## 视觉风格\n{style.strip()}")
    if scope:
        parts.append("## 范围与约束\n" + "\n".join(f"- {s}" for s in scope))
    if ideas:
        parts.append("## 创意亮点\n" + "\n".join(f"- {i}" for i in ideas))
    return "\n".join(parts)


def parse_brainstorm(text: str, force: bool) -> dict:
    """Validate one Brainstormer turn; returns the stored message content and meta."""
    try:
        payload = json.loads(_json_block(text))
    except json.JSONDecodeError as exc:
        raise ValueError(f"不是合法 JSON：{exc.msg}") from exc
    if not isinstance(payload, dict):
        raise ValueError("根节点必须是对象")
    reply = payload.get("reply")
    reply = reply.strip() if isinstance(reply, str) else ""
    done = payload.get("done") is True
    if force and not done:
        raise ValueError("已收到收束指令，必须输出 done=true 的摘要")
    if done:
        summary = payload.get("summary")
        if not isinstance(summary, dict):
            raise ValueError("done=true 时 summary 必须是对象")
        markdown = _summary_markdown(summary)
        reply = reply or "信息差不多了，我把需求整理成了下面这份摘要，确认后就开始生成。"
        return {"content": f"{reply}\n\n{markdown}", "meta": {"kind": "summary", "reply": reply, "summary": markdown}}

    questions = payload.get("questions")
    if not isinstance(questions, list) or not 1 <= len(questions) <= 3:
        raise ValueError("questions 需要 1-3 个问题")
    cleaned = []
    for index, item in enumerate(questions):
        if not isinstance(item, dict):
            raise ValueError(f"questions[{index}] 必须是对象")
        question = item.get("question")
        if not isinstance(question, str) or not question.strip():
            raise ValueError(f"questions[{index}].question 不能为空")
        options = _str_list(item.get("options"), f"questions[{index}].options", 0, 5, item_limit=40)
        cleaned.append({"question": question.strip()[:120], "options": options, "multi": item.get("multi") is True})
    if not reply:
        raise ValueError("reply 不能为空")
    lines = [reply]
    for index, q in enumerate(cleaned, 1):
        lines.append(f"{index}. {q['question']}" + (f"（候选：{' / '.join(q['options'])}）" if q["options"] else ""))
    return {"content": "\n".join(lines), "meta": {"kind": "questions", "reply": reply, "questions": cleaned}}


async def brainstorm(history: list[tuple[str, str]], force: bool) -> dict:
    messages = [ChatMessage(role="system", content=BRAINSTORM_SYSTEM)]
    messages += [ChatMessage(role=role, content=content) for role, content in history]
    if force:
        messages.append(ChatMessage(role="user", content=FORCE_SUMMARY_NOTE))
    service = AIHubService()
    options = {"model": BRAINSTORM_MODEL, "stream": False, "max_tokens": 1200, "enable_thinking": False}
    response = await service.gentxt(GenTxtRequest(messages=messages, temperature=0.6, **options))
    raw = response.content or ""
    try:
        return parse_brainstorm(raw, force)
    except ValueError as first_error:
        repair = GenTxtRequest(
            messages=[
                ChatMessage(role="system", content="你负责修正 JSON。只输出修正后的 JSON，不要代码块和其他文字。"),
                ChatMessage(
                    role="user",
                    content=f"期望格式：\n{BRAINSTORM_FORMAT}\n"
                    + ("必须输出 done=true 的收束格式。\n" if force else "")
                    + f"校验错误：{first_error}\n原始输出：\n{raw}",
                ),
            ],
            temperature=0.2,
            **options,
        )
        repaired = await service.gentxt(repair)
        try:
            return parse_brainstorm(repaired.content or "", force)
        except ValueError as exc:
            raise ValueError("头脑风暴的回复格式异常，请重试") from exc


def _request(model: str, system: str, user: str, *, stream: bool, max_tokens: int, temperature: float) -> GenTxtRequest:
    return GenTxtRequest(
        messages=[ChatMessage(role="system", content=system), ChatMessage(role="user", content=user)],
        model=model,
        stream=stream,
        max_tokens=max_tokens,
        temperature=temperature,
        enable_thinking=False,
    )


def stream_plan(prompt: str) -> AsyncGenerator[str, None]:
    request = _request(PLANNER_MODEL, PLANNER_SYSTEM, f"用户需求：\n{prompt}", stream=True, max_tokens=900, temperature=0.5)
    return AIHubService().gentxt_stream(request)


def stream_create(prompt: str, plan: str) -> AsyncGenerator[str, None]:
    user = f"用户需求：\n{prompt}\n\n实现计划：\n{plan}\n\n请直接输出完整 HTML。"
    request = _request(ENGINEER_MODEL, ENGINEER_CREATE_SYSTEM, user, stream=True, max_tokens=12000, temperature=0.4)
    return AIHubService().gentxt_stream(request)


def stream_edit(html: str, instruction: str) -> AsyncGenerator[str, None]:
    user = f"当前 HTML：\n{html}\n\n修改要求：\n{instruction}\n\n请输出修改后的完整 HTML。"
    request = _request(ENGINEER_MODEL, ENGINEER_EDIT_SYSTEM, user, stream=True, max_tokens=12000, temperature=0.3)
    return AIHubService().gentxt_stream(request)


def stream_element(html: str, selector: str, element_html: str, instruction: str) -> AsyncGenerator[str, None]:
    user = (
        f"页面完整 HTML（仅作上下文，不要输出）：\n{html}\n\n"
        f"目标元素选择器：{selector}\n目标元素当前 outerHTML：\n{element_html}\n\n"
        f"修改要求：{instruction}\n\n只输出替换后的该元素 outerHTML。"
    )
    request = _request(ENGINEER_MODEL, ENGINEER_ELEMENT_SYSTEM, user, stream=True, max_tokens=3000, temperature=0.3)
    return AIHubService().gentxt_stream(request)


async def summarize_changes(diff_text: str, instruction: str) -> list[str]:
    """Summarize a real old/new HTML diff into 1-6 short user-facing change items."""
    user = f"用户的修改要求（仅供参考，以 diff 为准）：{instruction or '（无）'}\n\nDiff：\n{diff_text}"
    request = _request(CHANGES_MODEL, CHANGES_SYSTEM, user, stream=False, max_tokens=300, temperature=0.2)
    response = await AIHubService().gentxt(request)
    try:
        data = json.loads(_json_block(response.content or ""))
    except json.JSONDecodeError as exc:
        raise ValueError("变更摘要格式异常") from exc
    if not isinstance(data, dict):
        raise ValueError("变更摘要格式异常")
    return _str_list(data.get("items"), "items", 1, 6, 30)


async def review(plan: str, html: str, runtime_errors: list[str]) -> str:
    errors = "\n".join(f"- {e}" for e in runtime_errors) if runtime_errors else "（未捕获到运行时报错）"
    user = f"实现计划：\n{plan or '（无）'}\n\n运行时报错：\n{errors}\n\nHTML 代码：\n{html}"
    request = _request(QA_MODEL, QA_SYSTEM, user, stream=False, max_tokens=500, temperature=0.2)
    response = await AIHubService().gentxt(request)
    return (response.content or "").strip()
