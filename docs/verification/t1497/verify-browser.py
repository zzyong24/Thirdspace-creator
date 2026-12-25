"""只读核对最终构建的本地浏览器记录，无需启动应用或模型。"""

import json
from hashlib import sha256
from pathlib import Path
from statistics import median
from struct import unpack

if not __debug__:
    raise RuntimeError("需要启用 Python 断言，请去掉 -O 选项。")

root = Path(__file__).resolve().parent
d = json.loads((root / "browser-check.json").read_bytes())
assert (
    d["worker_sha256"]
    == json.loads((root / "final-check.json").read_bytes())["manifest"]["worker"][
        "after"
    ]
)
for folder, count in (("t1495", 8), ("t1497", 9)):
    directory = root.parent / folder
    observation = json.loads((directory / "observation.json").read_bytes())
    visible = (directory / "visible-copy.json").read_bytes()
    assert observation["commit_sha"] == json.loads(visible)["commit_sha"] == d["commit"]
    assert len(json.loads(visible)["captures"]) == count
    assert observation["artifact_sha256"] == sha256(visible).hexdigest()

assert d["model"]["positioning"]["distinct"] == 11
for key in ("positioning", "short"):
    series = d["model"][key]
    assert len(series["timings"]) == series["requests"] == series["verified"] == 11
    first, *warm = [x["first"] for x in series["timings"]]
    assert all(
        x["trusted"] and x["posts"] == 1 and x["frame"] >= x["first"]
        for x in series["timings"]
    )
    print(
        key,
        "首发",
        first,
        "热发送中位数",
        median(warm),
        "两秒内",
        sum(x <= 2000 for x in warm),
    )
for key in ("auth401", "auth403", "invalid"):
    test = d["model"][key]
    assert test["requests"] == (4 if key == "invalid" else 1)
    assert test["stopped"]["posts"] == 1 and test["reloaded"]["posts"] == 0
    assert test["trusted"]
    for state in (test["stopped"], test["reloaded"]):
        assert (
            state["stopped"]
            and not state["retry"]
            and state["task"]
            and state["prompts"] == 1
        )
        if key.startswith("auth"):
            assert (
                state["settings"] and not state["hasAnswer"] and not state["automatic"]
            )
        else:
            assert state["hasNotice"]
assert d["model"]["invalid"]["toolOutputs"] == [0, 1, 2, 3]
for key in ("refresh", "stop"):
    test = d["model"][key]
    assert test["requests"] == 1 and test["closed"] == (key == "stop")
    assert (
        test["ended"]["replies"]
        == test["reopened"]["replies"]
        == (1 if key == "refresh" else 0)
    )
    assert (
        test["trusted"]
        and test["reopened"]["posts"] == 0
        and test["reopened"]["correct"] == (key == "refresh")
    )

assert len(d["screens"]) == 7
for kind in ("short", "positioning", "expanded"):
    views = d["layouts"][kind]
    assert [v["width"] for v in views] == (
        [3440] if kind == "expanded" else [3440, 1440, 800]
    )
    for view in views:
        name = f"review-{kind}-{view['width']}.png"
        image = (root / name).read_bytes()
        assert sha256(image).hexdigest() == d["screens"][name]["sha256"]
        assert unpack(">II", image[16:24]) == (view["width"], view["height"])
        assert (
            view["width"] == view["pageWidth"]
            and view["paragraphInside"]
            and view["controlsVisible"]
        )
        assert (
            view["bodyFont"]
            == view["inputFont"]
            == (21 if view["width"] == 3440 else 16)
        )
        assert not view.get("clipped")
        if kind == "expanded":
            assert (
                view["panel"][2:] == [3010, 1299]
                and view["text"][2] == 1240
                and view["input"][2] == 1300
            )

assert (
    sha256((root / "first-paragraph.html").read_bytes()).hexdigest()
    == d["chart"]["sha256"]
)
assert [v["width"] for v in d["chart"]["views"]] == [1440, 800, 375, 320]
for view in d["chart"]["views"]:
    assert len(view["series"]) == 4
    for i, (panel, value, width, box) in enumerate(view["series"]):
        assert (
            panel == "panel" + str(i) and value == ["1.68", "1.62", "0.79", "0.17"][i]
        )
        assert width == view["width"] and box[0] >= box[1] and box[3] > box[2] > 0
print("5 项故障检查、7 张页面原图和 16 次图表切换均已核对")
