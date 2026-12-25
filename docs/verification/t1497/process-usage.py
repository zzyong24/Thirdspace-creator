"""在独立进程树上测 chat.mts，ps 只请求进程关系与 RSS，结果不存标识。"""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time


def measure_tree(root):
    # Codex 使用独立进程组。按父子关系统计，不能只查宿主组。
    snap = subprocess.check_output(
        ["ps", "-A", "-o", "pid=,ppid=,rss="], text=True
    )
    children = {}
    sizes = {}
    for row in snap.splitlines():
        pid, parent, size = map(int, row.split())
        sizes[pid] = size
        children.setdefault(parent, []).append(pid)
    if root not in sizes:
        return None
    seen = set()
    pending = [root]
    while pending:
        current = pending.pop()
        if current not in seen:
            seen.add(current)
            pending.extend(children.get(current, ()))
    return len(seen), round(sum(sizes[i] for i in seen) / 1024, 2), round(sizes[root] / 1024, 2)


def run():
    root = Path(sys.argv[1]).resolve()
    script = "../docs/verification/t1497/chat.mts"
    engine = sys.argv[2]
    assert engine in ("pi", "codex")
    probe = "--probe" in sys.argv
    # 较短的等速组与 chat.mts --steady 对齐。默认长测保持原来的三列。
    steady = "--steady" in sys.argv
    columns = ["elapsedMs", "processes", "sumRssMiB"]
    if steady:
        columns.append("hostRssMiB")
    command = ["node", "--expose-gc", "--import", "tsx", script, "--steady" if steady else "--soak"]
    if engine == "codex":
        command.append("--codex")
    if probe:
        command.append("--probe")
    samples = []
    started = time.monotonic()
    # wait4 只计原宿主及系统归到它名下的回收子进程，排除本采样进程和 ps。
    with tempfile.TemporaryFile(mode="w+b") as stream, subprocess.Popen(
        command, cwd=root / "frontend", stdout=stream,
        env={**os.environ, "TSX_DISABLE_CACHE": "1"},
    ) as host:
        while True:
            pid, status, usage = os.wait4(host.pid, os.WNOHANG)
            if pid:
                host.returncode = os.waitstatus_to_exitcode(status)
                if host.returncode != 0:
                    raise RuntimeError(f"实验未完成，进程退出码 {host.returncode}")
                break
            snapshot = measure_tree(host.pid)
            if snapshot:
                samples.append([round((time.monotonic() - started) * 1000), *snapshot[:len(columns) - 1]])
            time.sleep(0.37)
        duration = time.monotonic() - started
        stream.seek(0)
        lines = [json.loads(line) for line in stream if line.startswith(b'{"ts":')]
    assert len(lines) == 1
    data = lines[0]
    assert data["engine"] == engine
    assert len(data["rows"]) == (1 if probe else 31 if steady else 181)
    assert data["period"] == (3400 if steady else 4000)
    assert max(row[1] for row in samples) > 1
    return {
        "timing": data,
        "elapsedSeconds": round(duration, 3),
        "userSeconds": round(usage.ru_utime, 3),
        "systemSeconds": round(usage.ru_stime, 3),
        "fsBlockIn": usage.ru_inblock,
        "fsBlockOut": usage.ru_oublock,
        "treeColumns": columns,
        "tree": samples,
    }


if __name__ == "__main__":
    print(json.dumps(run(), separators=(",", ":")))
