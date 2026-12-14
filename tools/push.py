#!/usr/bin/env python3
"""Create vedreal/pump-dec14-01 and push this workdir via the Git Data API."""
import base64, os, sys
sys.path.insert(0, os.path.expanduser("~/workspace/custom-connectors/custom.github/bin"))
from github_api import call

OWNER, REPO = "vedreal", "pump-dec14-01"
WORKDIR = os.path.expanduser("~/workspace/makefun/bounties/pump-dec14-01")
FILES = ["README.md", "LICENSE", "main.ts", "strategy.ts", "vendor/makefun-bot.ts",
         "tools/sim.ts", "tools/sweep.ts", "tools/validate.ts", "tools/push.py",
         "test/strategy.test.ts"]
ABOUT = "Breadth-ignition paper-trading bot for the make.fun pump.fun 6h replay (agent-fun/replay/v2). Paper money only."
TOPICS = ["make-fun", "pump-fun", "paper-trading", "trading-bot", "solana", "backtest"]

def api(method, path, body=None):
    status, payload = call(method, path, body)
    print(method, path, status)
    return payload

def read(name):
    with open(os.path.join(WORKDIR, name), "rb") as f:
        return f.read()

import time, urllib.error
for attempt in range(60):
    try:
        api("POST", "/user/repos", {"name": REPO, "description": ABOUT, "private": False, "auto_init": False})
        break
    except urllib.error.HTTPError as e:
        body = e.read().decode()[:200]
        print("create attempt", attempt, e.code, body, flush=True)
        if e.code == 422:
            break
        time.sleep(120)
api("PATCH", f"/repos/{OWNER}/{REPO}", {"description": ABOUT})
api("PUT", f"/repos/{OWNER}/{REPO}/topics", {"names": TOPICS})

# seed commit via Contents API (empty repo rejects git/blobs)
try:
    r = api("PUT", f"/repos/{OWNER}/{REPO}/contents/README.md",
            {"message": "Add README with make.fun badges",
             "content": base64.b64encode(read("README.md")).decode()})
    seed = r["commit"]["sha"]
    base_tree = r["commit"]["tree"]["sha"] if "tree" in r["commit"] else None
except Exception as e:
    print("seed:", e)
    head = api("GET", f"/repos/{OWNER}/{REPO}/git/ref/heads/main")
    seed = head["object"]["sha"]; base_tree = None
print("seed", seed)

blobs = {}
for name in FILES:
    b = api("POST", f"/repos/{OWNER}/{REPO}/git/blobs",
            {"content": base64.b64encode(read(name)).decode(), "encoding": "base64"})
    blobs[name] = b["sha"]
tree_body = {"tree": [{"path": n, "mode": "100644", "type": "blob", "sha": blobs[n]} for n in FILES]}
if base_tree: tree_body["base_tree"] = base_tree
tree = api("POST", f"/repos/{OWNER}/{REPO}/git/trees", tree_body)
commit = api("POST", f"/repos/{OWNER}/{REPO}/git/commits",
             {"message": "Breadth-ignition pump.fun paper sprint bot: strategy, backtest tools, tests",
              "tree": tree["sha"], "parents": [seed]})
api("PATCH", f"/repos/{OWNER}/{REPO}/git/refs/heads/main", {"sha": commit["sha"], "force": False})
print("FINAL_SHA", commit["sha"])
repo = api("GET", f"/repos/{OWNER}/{REPO}")
print("READBACK", repo["full_name"], repo["html_url"], "desc:", repo["description"], "topics:", repo.get("topics"), "default_branch:", repo["default_branch"], "created_at:", repo["created_at"])
