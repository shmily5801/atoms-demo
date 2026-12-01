"""End-to-end check for the Atoms-Demo studio API: plan -> codegen -> QA -> edit -> element edit.

Usage: python scripts/e2e_check.py [BASE_URL]
Prints first-token time, total time and artifact size for each AI step.
"""

import json
import re
import sys
import time
import uuid

import httpx

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:3000"
CID = str(uuid.uuid4())
client = httpx.Client(base_url=BASE, timeout=httpx.Timeout(200.0))
report: dict = {}


def sse(path: str, body: dict) -> dict:
    t0 = time.monotonic()
    first = None
    done = None
    err = None
    with client.stream("POST", path, json={"client_id": CID, **body}) as r:
        if r.status_code != 200:
            return {"status": r.status_code, "error": r.read().decode()[:300]}
        buf = ""
        for text in r.iter_text():
            buf += text.replace("\r\n", "\n")
            while "\n\n" in buf:
                raw, buf = buf.split("\n\n", 1)
                ev, data = "message", ""
                for line in raw.split("\n"):
                    if line.startswith("event:"):
                        ev = line[6:].strip()
                    elif line.startswith("data:"):
                        data += line[5:].strip()
                if not data:
                    continue
                d = json.loads(data)
                if ev == "chunk" and first is None:
                    first = time.monotonic() - t0
                elif ev == "done":
                    done = d
                elif ev == "error":
                    err = d
    return {"first_s": round(first or -1, 2), "total_s": round(time.monotonic() - t0, 2), "done": done, "error": err}


def pick(result: dict) -> dict:
    return {k: result.get(k) for k in ("first_s", "total_s", "error", "status")}


def main() -> None:
    boot = client.get("/api/v1/studio/bootstrap", params={"client_id": CID}).json()
    report["bootstrap"] = {"seeds": len(boot["seeds"]), "seed_bytes": [len(s["html"].encode()) for s in boot["seeds"]]}

    p = sse("/api/v1/studio/plan", {"prompt": "做一个记账本：记录收入和支出（金额、分类、备注），显示本月结余，并按分类展示支出占比。"})
    report["plan"] = pick(p)
    if not p.get("done"):
        return
    pid = p["done"]["project"]["id"]
    report["plan"]["title"] = p["done"]["project"]["title"]

    g = sse("/api/v1/studio/codegen", {"project_id": pid})
    report["codegen"] = pick(g)
    if not g.get("done"):
        return
    v1 = g["done"]["version"]
    report["codegen"]["bytes"] = v1["size_bytes"]

    t = time.monotonic()
    q = client.post(
        "/api/v1/studio/qa",
        json={"client_id": CID, "project_id": pid, "version_id": v1["id"], "runtime_errors": []},
    ).json()
    report["qa"] = {"s": round(time.monotonic() - t, 2), "passed": q["message"]["meta"].get("passed"), "text": q["message"]["content"][:200]}

    e = sse(
        "/api/v1/studio/edit",
        {"project_id": pid, "base_version_id": v1["id"], "instruction": "把页面主色改成深绿色，并在标题下方加一行副标题“简单记账，清楚花钱”"},
    )
    report["edit"] = pick(e)
    if e.get("done"):
        v2 = e["done"]["version"]
        html2 = e["done"]["html"]
        report["edit"].update(bytes=v2["size_bytes"], version_no=v2["version_no"])
        m = re.search(r"<h1[^>]*>.*?</h1>", html2, re.S)
        if m:
            el = m.group(0)
            x = sse(
                "/api/v1/studio/element-edit",
                {"project_id": pid, "base_version_id": v2["id"], "instruction": "标题文字改成“我的小账本”，前面加一个 💰", "selector": "h1", "element_html": el},
            )
            report["element"] = pick(x)
            if x.get("done"):
                frag = x["done"]["fragment"]
                report["element"]["fragment"] = frag[:200]
                r3 = client.post(
                    "/api/v1/studio/element-commit",
                    json={"client_id": CID, "project_id": pid, "base_version_id": v2["id"], "html": html2.replace(el, frag, 1), "selector": "h1"},
                )
                report["element"]["commit_status"] = r3.status_code
                if r3.status_code == 200:
                    report["element"]["version_no"] = r3.json()["version"]["version_no"]

    detail = client.get(f"/api/v1/studio/projects/{pid}", params={"client_id": CID}).json()
    report["persisted"] = {
        "versions": [(v["version_no"], v["source"], v["size_bytes"]) for v in detail["versions"]],
        "messages": [m["role"] for m in detail["messages"]],
    }
    other = client.get(f"/api/v1/studio/projects/{pid}", params={"client_id": str(uuid.uuid4())})
    report["other_client_status"] = other.status_code
    report["quota_after"] = client.get("/api/v1/studio/quota", params={"client_id": CID}).json()
    report["project_id"] = pid
    report["client_id"] = CID


if __name__ == "__main__":
    try:
        main()
    finally:
        print(json.dumps(report, ensure_ascii=False, indent=1))
