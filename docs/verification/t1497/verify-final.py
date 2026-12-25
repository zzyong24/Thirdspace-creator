"""从已经完成的本地实验采集数字或直接复核已归档记录。不会启动模型或浏览器。"""

from pathlib import Path
from statistics import median
from hashlib import sha256
import sys, json, math, re
import subprocess

location = Path(__file__).resolve().parent
archive = location / "final-check.json"
versions = ("before", "after")
engines = ("pi", "codex")


def collect(logs, old):
    def lines(stem):
        rows = (logs / (stem + ".log")).read_text().splitlines()
        return [json.loads(r) for r in rows if r.startswith("{")]

    def get(stem):
        (row,) = lines(stem)
        return row

    def digest(file):
        return sha256(file.read_bytes()).hexdigest()

    main = json.loads((location / "measurements.json").read_text())["manifest"]
    new = location.parents[2]
    revision = "6b03898ba1ee811118bf59f64236bf7fa4ec6a88"
    # 历史数据不能自动沿用到已经改动的产品代码。
    subprocess.run(
        [
            "git",
            "diff",
            "--exit-code",
            "--quiet",
            revision,
            "--",
            "ai-worker/src",
            "backend/src",
            "frontend/src",
            "contract/src",
        ],
        cwd=new,
        check=True,
    )
    workers = {
        v: digest(root / "ai-worker/dist/execution-worker.cjs")
        for v, root in zip(versions, [old, new])
    }
    assert workers["before"] == main["worker"]["before"]
    assert digest(new / "pnpm-lock.yaml") == digest(old / "pnpm-lock.yaml") == main["lock"]
    manifest = dict(main, worker=workers, product=revision)
    results = dict(
        manifest=manifest,
        parity=get("isolate-parity"),
        strict=lines("isolate-strict"),
        templateProbe=lines("isolate-templates"),
        ready=lines("final-ready"),
    )
    for v in versions:
        results[v] = dict(
            schema=[get(f"isolate-schema-{v}-{i}") for i in range(5)],
            queue=get(f"final-queue-{v}"),
            idle=[get(f"final-idle-{v}-{i}") for i in range(2)],
            steady=[get(f"final-steady-{v}-{i}") for i in range(2)],
            processTree=[get(f"tree-{v}-{i}") for i in range(2)],
            service={e: get(f"final-{e}-{v}") for e in engines},
        )
    results["restart"] = {
        e + "-" + k: get(f"final-restart-{e}-{k}")
        for e in engines
        for k in ("before", "after", "upgrade")
    }
    return results


def percentiles(values):
    a = sorted(values)
    return [round(median(a), 5), a[math.ceil(0.95 * len(a)) - 1]]


def tree_stats(run):
    rows = run["tree"]
    assert run["treeColumns"] == ["elapsedMs", "processes", "sumRssMiB", "hostRssMiB"]
    assert len(rows) > 2 and all(total >= host >= 0 for _, _, total, host in rows)
    assert rows[-1][0] <= run["elapsedSeconds"] * 1000 + 1
    # 以实际采样间隔对相邻两点的均值加权，限定在第一次和最后一次有效读数之间。
    intervals = [b[0] - a[0] for a, b in zip(rows, rows[1:])]
    assert min(intervals) > 0
    pressure = sum(
        (a[2] + b[2]) * gap / 2 for a, b, gap in zip(rows, rows[1:], intervals)
    )
    return dict(
        reads=len(rows), maxGapMs=max(intervals), maxProcesses=max(r[1] for r in rows),
        treeMiB=percentiles(r[2] for r in rows), hostMiB=percentiles(r[3] for r in rows),
        maxTreeMiB=max(r[2] for r in rows), meanTreeMiB=round(pressure / sum(intervals), 2),
        cpuSeconds=round(run["userSeconds"] + run["systemSeconds"], 3),
    )


def verify(d):
    if not __debug__:
        raise RuntimeError("请开启 Python 断言再验证数据")
    p = d["parity"]
    assert p["templates"] == p["shapes"] == 54 and p["accepted"] + p["rejected"] == 1536
    assert p["values"] + p["malformed"] == 20000 and p["named"] == 0
    print("动态模板对照", p)
    inventory, probe = d["strict"]
    assert len(inventory["templates"]["native"]) == 6
    assert inventory["templates"]["native"] == inventory["templates"]["frozen"]
    plain, constrained = probe["wire"]
    assert plain["format"] is None and constrained["format"]["strict"]
    assert plain["repeated"] and not constrained["repeated"]
    repeated_inventory, transport, cases = d["templateProbe"]
    assert repeated_inventory == inventory
    assert transport["compatProvider"] == transport["strictProvider"] == "loopback"
    assert [r["format"] for r in transport["wire"]] == [plain["format"], constrained["format"]]
    samples = cases["templates"]
    assert sorted(r["id"] for r in samples) == sorted(inventory["templates"]["native"])
    assert all(r["strict"] and r["local"] and r["repeated"] == [True, False] for r in samples)
    assert {r["id"] for r in cases["counterexamples"]} == {"asset.classify", "copilot.assist"}
    assert all(r["jsonSchema"] and r["frozen"] and not r["local"] for r in cases["counterexamples"])
    print("模板字节", {r["id"]: r["bytes"] for r in samples})
    print("本地校验反例", cases["counterexamples"])
    for col, v in enumerate(versions):
        tests = d[v]["schema"]
        assert len(tests) == 5
        print(
            v,
            "每个进程组中位数再取中位数",
            {k: median(median(t["local"][k]) for t in tests) for k in tests[0]["local"]},
        )
        for problem, n in [("format", 3), ("empty", 2)]:
            samples = [
                s for t in tests for s in t["network"] if s["mode"] == problem and not s["warmup"]
            ]
            assert len(samples) == 25
            assert all(
                r["settled"] == r["requests"] == (n if col else 10) and r["saved"] == 0
                for r in samples
            )
            assert all(
                r["reason"] == ("STRUCTURED_OUTPUT_INVALID" if col else "probe_limit")
                for r in samples
            )
            print(
                v,
                problem,
                "请求、字节、毫秒",
                sum(r["requests"] for r in samples),
                sum(r["bytes"] for r in samples),
                percentiles(s["ms"] for s in samples),
            )
        ready, diag = d["ready"]
        assert len(ready["pairs"]) == 24 and len(diag["pairs"]) == 8
        print(
            v,
            "就绪",
            percentiles(pair[col] for pair in ready["pairs"]),
            "探针",
            {k: median(pair[col][k] for pair in diag["pairs"]) for k in ["cpuMs", "rssMiB"]},
        )
        assert len(d[v]["queue"]["rows"]) == 13
        print(v, "空闲领取", percentiles(r[3] for r in d[v]["queue"]["rows"]))
        for e in engines:
            s = d[v]["service"][e]
            assert len(s["rows"]) == 31 and s["engine"] == e
            assert all(r[8:11] == [1, 1, 2] for r in s["rows"])
            print(
                v,
                e,
                "热发送",
                {s["columns"][k]: percentiles(r[k] for r in s["rows"][1:]) for k in [5, 7, 12, 13]},
            )
        for row in d[v]["idle"]:
            assert row["requests"] == 0 and 30150 <= row["durationMs"] < 31500
            print(v, "待机", row)
        assert len(d[v]["steady"]) == len(d[v]["processTree"]) == 2
        for group in d[v]["steady"] + [r["timing"] for r in d[v]["processTree"]]:
            assert group["engine"] == "codex" and group["period"] == 3400
            rows = group["rows"]
            assert len(rows) == 31 and all(r[8:11] == [1, 1, 2] for r in rows)
            assert all(abs(r[0] - i * 3400) < 110 for i, r in enumerate(rows[1:]))
            snapshots = group["snapshots"]
            end = snapshots[-1]
            assert len(snapshots) == 32 and end["stage"] == "final"
            assert snapshots[0]["stage"] == "start" and 101900 < end["elapsed"] < 104000
            print(
                v,
                "Codex 等速",
                {
                    "rssAfterTurn": percentiles(r[13] for r in rows[1:]),
                    "rssBeforeNext": percentiles(r["rssMiB"] for r in snapshots[1:-1]),
                    "meanBeforeNext": round(sum(r["rssMiB"] for r in snapshots[1:-1]) / 30, 2),
                    "maxOffsetMs": round(max(abs(r[0] - i * 3400) for i, r in enumerate(rows[1:])), 2),
                    "warmPeak": snapshots[0]["maxMiB"],
                    "peakRss": end["maxMiB"],
                    "postGcRss": end["rssMiB"],
                    "postGcHeap": end["heapMiB"],
                    "cpuSeconds": (end["userMs"] + end["systemMs"]) / 1000,
                },
            )
        for run in d[v]["processTree"]:
            print(v, "含子进程", tree_stats(run))
    totals = {"replays": 0, "disconnects": 0, "calls": 0, "cancelled": 0}
    assert len(d["restart"]) == 6
    for name, suite in d["restart"].items():
        e, scenario = name.split("-")
        assert e == suite["engine"] and suite["upgrade"] == (scenario == "upgrade")
        seed, resume, reread = suite["rows"]
        assert [r["stage"] for r in suite["rows"]] == ["seed", "resume", "reread"]
        assert seed["successful"] == seed["streams"] == 1
        assert resume["successful"] == resume["streams"] == 5
        assert [r["counts"] for r in suite["rows"]] == [
            [1, 0, 0, 0, 0, 0],
            [0, 0, 1, 1, 1, 1],
            [0] * 6,
        ]
        assert resume["maxBusy"] == 2 and resume["detached"] == 2 and resume["replayed"] == 21
        assert reread["replayed"] == reread["successful"] == reread["streams"] == 5
        assert all(r["cancelled"] == 1 for r in suite["rows"])
        totals["cancelled"] += reread["cancelled"]
        for r in suite["rows"]:
            totals["calls"] += sum(r["counts"])
            totals["replays"] += r["replayed"]
            totals["disconnects"] += r["detached"]
    print("六组重启合计", totals)


if __name__ == "__main__":
    if len(sys.argv) == 3:
        record = collect(*[Path(t).resolve() for t in sys.argv[1:]])
        verify(record)
        wire = json.dumps(record, ensure_ascii=False, separators=(",", ":")) + "\n"
        assert not re.search(
            r"/Users/|/var/folders|Authorization:|Bearer |https?://127\.0\.0\.1:", wire, re.I
        )
        archive.write_text(wire)
    else:
        assert len(sys.argv) == 1
        verify(json.loads(archive.read_text()))
    print("SHA-256", sha256(archive.read_bytes()).hexdigest())
