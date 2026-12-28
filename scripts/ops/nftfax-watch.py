#!/usr/bin/env python3
"""Runs on the Hetzner box from cron (installed as /opt/ops/nftfax-watch.py).

1. Indexer stall check: each indexer's processed block vs the chain head.
2. Mint reconcile: every on-chain FaxMinted gets a worker mint record and a
   non-expiring tray doc, even when the browser never reported the mint.
3. Backup check: mints older than 3h need Arweave and Filebase copies.

Exit 1 on any problem. If HEALTHCHECK_URL is set in /opt/ops/watch.env, pings
it on success and <url>/fail otherwise.
"""
import json
import sqlite3
import time
import urllib.request

WORKER = "http://localhost:8787"
APP = "http://localhost:3002"
DB = "file:/opt/ghostagent/bun-worker/data/nftmail.db?mode=ro"
# name, hasura port, RPC, max blocks behind head (~30 min)
INDEXERS = [
    ("nftfax", 8090, "https://base-rpc.publicnode.com", 900),
    ("ghostagent", 8091, "https://rpc.gnosischain.com", 360),
]


def read_env(path):
    try:
        with open(path) as f:
            return dict(
                (k, v.strip().strip('"'))
                for k, v in (line.split("=", 1) for line in f if "=" in line and not line.startswith("#"))
            )
    except FileNotFoundError:
        return {}


def read_json(path):
    try:
        with open(path) as f:
            return json.load(f)
    except FileNotFoundError:
        return {}


def call(url, body=None, headers=None):
    req = urllib.request.Request(
        url,
        json.dumps(body).encode() if body else None,
        {"Content-Type": "application/json", "User-Agent": "nftfax-watch", **(headers or {})},
    )
    with urllib.request.urlopen(req, timeout=30) as res:
        return json.load(res)


def graphql(port, query):
    return call(f"http://127.0.0.1:{port}/v1/graphql", {"query": query})["data"]


def check_indexers():
    problems = []
    for name, port, rpc, max_lag in INDEXERS:
        try:
            head = int(call(rpc, {"jsonrpc": "2.0", "id": 1, "method": "eth_blockNumber", "params": []})["result"], 16)
            done = graphql(port, "{ _meta { progressBlock } }")["_meta"][0]["progressBlock"]
            if head - done > max_lag:
                problems.append(f"{name} indexer is {head - done} blocks behind")
        except Exception as e:
            problems.append(f"{name} indexer check failed: {e}")
    return problems


def reconcile_mints():
    env = read_env("/opt/ghostagent/bun-worker/.env")
    auth = {"X-Worker-Secret": env["WORKER_SECRET"]}
    admin = env["WEBHOOK_SECRET"]
    db = sqlite3.connect(DB, uri=True)
    rows = db.execute("select key, value, expires_at from kv where key like 'tray%'").fetchall()
    kv = {k: v for k, v, _ in rows}
    expiring = {k for k, _, exp in rows if exp}
    records = {k[len("tray-mint:base:"):]: json.loads(v) for k, v in kv.items() if k.startswith("tray-mint:base:")}
    recorded = {str(r.get("baseTokenId")) for r in records.values()}
    mints = graphql(8090, "{ NFTFaxCollectibleV2_FaxMinted { mintedTokenId trayId transactionHash blockTimestamp } }")
    problems = []
    backed_up = read_json("/opt/ops/filebase-state.json")
    for m in mints["NFTFaxCollectibleV2_FaxMinted"]:
        token, tray = m["mintedTokenId"], m["trayId"]
        if time.time() - int(m["blockTimestamp"]) > 3 * 3600:
            if not json.loads(kv.get(f"tray-arweave:{tray}", "{}")).get("arweaveImageUri") and int(token) > 76:
                problems.append(f"mint #{token} has no complete Arweave copy")
            if token not in backed_up:
                problems.append(f"mint #{token} is not backed up to Filebase")
        try:
            # Early mints were recorded under the forwarded hop, without a token id.
            fwd = json.loads(kv.get(f"tray-fwd:{tray}", "{}")).get("forwardedTrayId")
            legacy = fwd in records and records[fwd].get("baseTokenId") is None
            if token not in recorded and tray not in records and not legacy:
                attrs = {a["trait_type"]: a.get("value") for a in call(f"{APP}/api/metadata/{token}")["attributes"]}
                if attrs.get("Fax Tray ID") != tray:
                    raise ValueError("pinned metadata names a different tray")
                doc = json.loads(kv.get(f"tray:{tray}", "{}"))
                collections = doc.get("chainCollections") or []
                record = {
                    "mintedAt": int(m["blockTimestamp"]) * 1000,
                    "baseTx": m["transactionHash"],
                    "baseTokenId": int(token),
                    "ipfsCid": None,
                    "arweaveUri": None,
                    "minterLocal": str(attrs.get("Minting Token ID", "")).lower() or None,
                    "hops": max(0, doc["chainDepth"] - 1) if "chainDepth" in doc else int(attrs.get("Chain Depth", 0)),
                    "communitiesBridged": len(collections) or 1,
                    "collections": collections,
                    "participants": len(doc.get("chainParticipants") or []),
                    "recordedLate": True,
                }
                call(WORKER, {"action": "kvPut", "key": f"tray-mint:base:{tray}", "value": json.dumps(record),
                              "ownerAddress": "0x0000000000000000000000000000000000000000",
                              "webhookSecret": admin}, auth)
                print(f"recorded missing mint #{token} ({tray})")
            if f"tray:{tray}" in expiring:
                call(WORKER, {"action": "kvPut", "key": f"tray:{tray}", "value": kv[f"tray:{tray}"],
                              "ownerAddress": "0x0000000000000000000000000000000000000000",
                              "webhookSecret": admin}, auth)
                print(f"pinned tray doc for #{token} ({tray})")
        except Exception as e:
            problems.append(f"mint #{token} reconcile failed: {e}")
    return problems


def main():
    problems = check_indexers()
    try:
        problems += reconcile_mints()
    except Exception as e:
        problems.append(f"mint reconcile failed: {e}")
    for p in problems:
        print(p)
    url = read_env("/opt/ops/watch.env").get("HEALTHCHECK_URL")
    if url:
        urllib.request.urlopen(url + ("/fail" if problems else ""), data="\n".join(problems).encode() or None, timeout=15)
    raise SystemExit(1 if problems else 0)


if __name__ == "__main__":
    main()
