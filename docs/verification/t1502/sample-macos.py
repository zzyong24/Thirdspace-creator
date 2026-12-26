"""隔离生产服务进程树的独立采样。记录每个进程的累计 CPU 与磁盘计数，RSS 可以求同刻和。
python3 sample-macos.py <lab> test-msa6 test-msb6 mf 0 23
"""
import ctypes as c
import json
import re
import sys
import time
from pathlib import Path

root, a, b, label, first, count = sys.argv[1:]
root = Path(root).resolve(strict=True)
assert sys.platform == "darwin" and re.fullmatch("[a-z][a-z0-9]{0,24}", label)
assert 0 <= int(first) and 0 < int(count) <= 30
for home in (a, b):
    assert re.fullmatch("test-ms[ab][0-9]*", home)
    assert (root / home / "isolated-creatoros-1502").is_file()

proc = c.CDLL("/usr/lib/libproc.dylib")
scale = (c.c_uint32 * 2)()
assert c.CDLL("/usr/lib/libSystem.dylib").mach_timebase_info(c.byref(scale)) == 0
assert scale[0] and scale[1]

def collect(pid, seen):
    if pid in seen:
        return
    seen.add(pid)
    # rusage_info_v2 来自系统 sys/resource.h，前两格是 UUID。
    u = (c.c_uint64 * 20)()
    if proc.proc_pid_rusage(pid, 2, c.byref(u)) != 0:
        return
    yield dict(pid=pid, rss=u[8], footprint=u[9], cpuTicks=u[2]+u[3],
               cpuMs=round((u[2]+u[3])*scale[0]/scale[1]/1e6, 3),
               reads=u[18], writes=u[19], since=u[10])
    ids = (c.c_int * 256)()
    n = proc.proc_listchildpids(pid, ids, c.sizeof(ids))
    assert n < len(ids), "树过大，不能以部分数据代替整棵树"
    for child in ids[:max(n, 0)]:
        yield from collect(child, seen)

stop = time.monotonic() + 9*3600
for i in range(int(first), int(first) + int(count)):
    trial = label + "x" + str(i)
    marker = root / ("pair-" + trial)
    active = {}
    with marker.with_suffix(".tree.jsonl").open("x") as log:
        while not marker.with_suffix(".closed.json").exists():
            before = time.monotonic()
            assert before < stop and not marker.with_suffix(".abort").exists()
            for key, home in zip("AB", (a, b)):
                path = root / home / (trial + ".process.json")
                if not path.exists():
                    continue
                if key not in active:
                    try:
                        meta = json.loads(path.read_text())
                    except json.JSONDecodeError:
                        continue
                    assert meta["trial"] == trial and meta["platform"] == "darwin"
                    active[key] = meta
                meta = active[key]
                direct = (c.c_int * 8)()
                n = proc.proc_listchildpids(meta["owner"], direct, c.sizeof(direct))
                if meta["app"] not in direct[:max(0, n)]:
                    continue
                row = dict(trial=trial, key=key, timebase=list(scale), now=time.time_ns() // 1000000,
                           nodes=list(collect(meta["app"], set())))
                if row["nodes"]:
                    print(json.dumps(row, separators=(",", ":")), file=log, flush=True)
            time.sleep(max(0, 1 - (time.monotonic()-before)))
    print("TREE", trial, len(active), flush=True)
