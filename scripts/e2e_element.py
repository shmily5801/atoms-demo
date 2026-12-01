"""Element-level edit check against an existing project, plus repeated planner first-token sampling.

Usage: python scripts/e2e_element.py BASE_URL CLIENT_ID PROJECT_ID
"""

import json
import re
import sys
import time

import httpx

BASE, CID, PID = sys.argv[1], sys.argv[2], int(sys.argv[3])
client = httpx.Client(base_url=BASE, timeout=httpx.Timeout(200.0))
report: dict = {}


def sse(path: str, body: dict) -> dict:
    t0 = time.monotonic()
    first = done = err = None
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


detail = client.get(f"/api/v1/studio/projects/{PID}", params={"client_id": CID}).json()
version_id = detail["project"]["current_version_id"]
html = detail["current_html"]
report["headings"] = re.findall(r"<(h[1-3])\b[^>]*>", html)[:6]

match = re.search(r"<(h1|h2)\b[^>]*>.*?</\1>", html, re.S) or re.search(r"<button\b[^>]*>.*?</button>", html, re.S)
if match:
    element = match.group(0)
    tag = match.group(1) if match.lastindex else "button"
    report["element_source"] = element[:200]
    x = sse(
        "/api/v1/studio/element-edit",
        {"project_id": PID, "base_version_id": version_id, "instruction": "文字改成“我的小账本”，前面加一个 💰",
         "selector": tag, "element_html": element},
    )
    report["element"] = {k: x.get(k) for k in ("first_s", "total_s", "error", "status")}
    if x.get("done"):
        fragment = x["done"]["fragment"]
        report["element"]["fragment"] = fragment[:200]
        r = client.post(
            "/api/v1/studio/element-commit",
            json={"client_id": CID, "project_id": PID, "base_version_id": version_id,
                  "html": html.replace(element, fragment, 1), "selector": tag},
        )
        report["element"]["commit_status"] = r.status_code
        if r.status_code == 200:
            saved = r.json()["version"]
            report["element"].update(version_no=saved["version_no"], bytes=saved["size_bytes"])

samples = []
for prompt in ["做一个 BMI 计算器，显示区间和建议", "做一个倒计时器，可以设置分钟数"]:
    p = sse("/api/v1/studio/plan", {"prompt": prompt})
    samples.append({"first_s": p.get("first_s"), "total_s": p.get("total_s"), "error": p.get("error")})
report["planner_samples"] = samples
report["quota_after"] = client.get("/api/v1/studio/quota", params={"client_id": CID}).json()
print(json.dumps(report, ensure_ascii=False, indent=1))
