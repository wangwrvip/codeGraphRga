"""`doc-kit flow`：任务开始 / 检查 / 收尾的轻量流程。

职责：
- `flow start`：记录当前任务（`.doc-kit/flow.json`）并把进度记忆的「正在执行」
  切到本任务；任务优先从 `任务列表/index.md` 的导航表发现，找不到再回落旧
  `tasks/*.md`；
- `flow check`：按映射表检查产物是否在该在的地方（「正在执行」指向、追溯链、
  模块修改日志、测试设计、测试记录、测试报告、「已执行」），只做确定性判断；
- `flow close`：先跑检查，强项通过后写一条「已执行」骨架并删除状态；
- `flow context`：按代码路径查该模块的需求 / 设计 / 用例 / 审核文档。

不负责：判断文档内容质量（交给 `doc-kit-audit`）、阻断写入（钩子仍 fail-open）、
替代 `doc_lint.py` 的结构规则。所有路径、章节名与表头都从语言剖面取，不写死中文。

用法：

    python3 tools/doc_kit/doc_flow.py start [--task N] [--target DIR]
    python3 tools/doc_kit/doc_flow.py check [--task N] [--json] [--strict]
    python3 tools/doc_kit/doc_flow.py close [--task N]
    python3 tools/doc_kit/doc_flow.py context <路径> [--json] [--target DIR]
"""
from __future__ import annotations

import argparse
import json
import os
import posixpath
import re
import sys
import time

sys.dont_write_bytecode = True       # 不往目标项目里写 __pycache__
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import doc_common  # noqa: E402
import doc_lint    # noqa: E402
import messages    # noqa: E402

STATE_REL = ".doc-kit/flow.json"     # 当前任务状态（相对项目根，入库共享）
STATE_VERSION = 1

_DATE_RE = re.compile(r"\b(\d{4}-\d{2}-\d{2})\b")
_H2_RE = re.compile(r"(?m)^##\s+(.+?)\s*$")
_H1_RE = re.compile(r"(?m)^#\s+(.+?)\s*$")


# ---------------------------------------------------------------------------
# 基础读写
# ---------------------------------------------------------------------------

def project_root(target: str) -> str:
    """把命令行给的目录转成绝对路径。"""
    return os.path.realpath(os.path.abspath(target))


def load_config(root: str) -> dict:
    """读项目配置；配置损坏时抛 ConfigError，由调用方转成退出码 2。"""
    return doc_common.load_config(root)


def language(config: dict) -> str:
    return doc_common.language_of(config)


def docs_root(root: str, config: dict) -> str:
    return doc_common.docs_root(root, config)


def read_text(path: str):
    """读 UTF-8 文本；不存在或读不出返回 None。"""
    try:
        with open(path, "r", encoding="utf-8") as fh:
            return fh.read()
    except (OSError, UnicodeDecodeError):
        return None


def write_text_atomic(path: str, text: str) -> None:
    """原子写：先写同目录临时文件再 os.replace，避免半截文件。"""
    directory = os.path.dirname(path)
    if directory:
        os.makedirs(directory, exist_ok=True)
    temp = path + ".tmp"
    with open(temp, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)
    os.replace(temp, path)


def state_path(root: str) -> str:
    return os.path.join(root, *STATE_REL.split("/"))


def load_state(root: str):
    """读 `.doc-kit/flow.json`；不存在或不可解析返回 None。"""
    raw = read_text(state_path(root))
    if raw is None:
        return None
    try:
        data = json.loads(raw)
    except ValueError:
        return None
    return data if isinstance(data, dict) else None


def save_state(root: str, state: dict) -> None:
    write_text_atomic(state_path(root), json.dumps(state, ensure_ascii=False, indent=2) + "\n")


def clear_state(root: str) -> None:
    try:
        os.remove(state_path(root))
    except OSError:
        pass


# ---------------------------------------------------------------------------
# 任务发现与进度记忆
# ---------------------------------------------------------------------------

# 追溯链用到的 link 键；顺序固定，输出与检查都按这个顺序。
_LINK_KEYS = ("requirement", "design", "test_case", "review", "plan")

_LINK_KIND_KEYS = {
    "requirement": "flow.progress.kind.requirement",
    "design": "flow.progress.kind.design",
    "test_case": "flow.progress.kind.test_case",
    "review": "flow.progress.kind.review",
    "plan": "flow.progress.kind.plan",
}


def _cells(line: str) -> list:
    """把一行 Markdown 表格拆成单元格；去掉首尾的 `|` 与每格空白。"""
    return [cell.strip() for cell in line.strip().strip("|").split("|")]


def _separator_row(line: str) -> bool:
    """判断一行是否是 Markdown 表格的分隔线（只含 -、: 与空格）。"""
    cells = _cells(line)
    return bool(cells) and all(set(cell) <= set("-: ") for cell in cells)


def _registry_rows(text: str, number_header: str, title_header: str):
    """解析任务导航表，返回 [(表头, 数据行), ...]。

    只认表头同时含编号列与标题列的表格；表头行是 `|` 开头、下一行是分隔线
    的那一行。列名由语言剖面给出，避免在规则里写死中文。多个表按出现顺序
    返回，数据行跳过表头与分隔线。
    """
    # 代码块里的示例表不算登记表：先挖掉围栏代码块与行内代码，行号保持不变。
    lines = doc_lint.strip_code(text or "").splitlines()
    rows = []
    index = 0
    while index + 1 < len(lines):
        header = lines[index].strip()
        if header.startswith("|") and _separator_row(lines[index + 1]):
            headers = _cells(header)
            if {number_header, title_header} <= set(headers):
                index += 2
                while index < len(lines) and lines[index].strip().startswith("|"):
                    if not _separator_row(lines[index]):
                        rows.append((headers, _cells(lines[index])))
                    index += 1
                continue
        index += 1
    return rows


def _task_number(value: str):
    """从编号单元格取整数：接受 `TASK-001`、`TASK-1`、`1`；取不到返回 None。"""
    match = re.search(r"(?i)(?:TASK[-\s]*)?0*(\d+)\s*$", (value or "").strip())
    return int(match.group(1)) if match else None


def _cell_target(cell: str, base_rel: str, empty_cells) -> str:
    """把关联单元格归一成相对文档根的路径。

    支持 `[文字](路径)` 与反引号 / 纯文本路径。纯文本路径按文档根解析；
    Markdown 链接按登记表所在目录解析（`./`、`../`），因此从 `任务列表/`
    指回文档根要写 `../`；以 `/` 开头视为文档根绝对路径。锚点 `#...` 会被
    去掉，只保留文件部分参与存在性检查。空、`—`、`无`、`TBD` 与外链返回空串。
    `empty_cells` 由语言剖面给出，兼容中文的「无」与英文的 none。
    """
    cell = (cell or "").strip()
    if not cell:
        return ""
    match = re.search(r"\]\(\s*([^)]+?)\s*\)", cell)
    target = match.group(1) if match else cell
    target = target.strip().strip("`").strip()
    # 锚点不参与文件存在性判断；`#section` 这种纯锚点视为没有目标。
    target = target.split("#", 1)[0].strip()
    if target.lower() in empty_cells:
        return ""
    if re.match(r"(?i)^(?:[a-z][a-z0-9+.-]*://|mailto:)", target) or target.startswith("#"):
        return ""
    if target.startswith("/"):
        return posixpath.normpath(target.lstrip("/"))
    if target.startswith("./") or target.startswith("../"):
        return posixpath.normpath(posixpath.join(posixpath.dirname(base_rel), target))
    return posixpath.normpath(target)


def _task_from_registry(root: str, config: dict, number=None):
    """从任务导航表取任务；没有登记表或没有命中返回 None。"""
    prof = doc_common.profile(language(config))
    rel = prof["task_index"]
    path = os.path.join(docs_root(root, config), *rel.split("/"))
    headers_to_keys = {header: key for key, header in prof["task_registry_headers"].items()}
    empty_cells = set(cell.lower() for cell in prof["empty_link_cells"])
    candidates = {}
    for headers, cells in _registry_rows(
            read_text(path) or "",
            prof["task_registry_headers"]["number"],
            prof["task_registry_headers"]["title"]):
        values = {}
        for header, cell in zip(headers, cells):
            key = headers_to_keys.get(header)
            if key:
                values[key] = cell
        task_number = _task_number(values.get("number", ""))
        title = values.get("title", "").strip()
        if task_number is None or not title:
            continue
        candidates[task_number] = values
    if not candidates:
        return None
    chosen = int(number) if number is not None else max(candidates)
    if chosen not in candidates:
        return None
    values = candidates[chosen]
    links = {key: _cell_target(values.get(key, ""), rel, empty_cells)
             for key in _LINK_KEYS}
    return {"number": chosen, "name": values["title"].strip(),
            "file": "TASK-%03d" % chosen, "rel": rel, "path": path,
            "kind": "registry", "links": links}


def discover_task(root: str, config: dict, number=None):
    """找当前任务：先查任务导航表，找不到再回落旧的任务文档。

    登记表命中时返回 `kind="registry"`，任务事实在 `任务列表/index.md`，
    `links` 带需求 / 设计 / 用例 / 审核 / 计划路径；旧任务文档返回
    `kind="legacy"`，保持原有行为。不给 number 时取编号最大的一个；给了
    number 必须精确命中，找不到返回 None。
    """
    task = _task_from_registry(root, config, number)
    if task is not None:
        return task

    prof = doc_common.profile(language(config))
    directory = os.path.join(docs_root(root, config), *prof["task_dir"].split("/"))
    suffix = prof["task_suffix"]
    found = {}
    try:
        names = os.listdir(directory)
    except OSError:
        return None
    for name in names:
        if not name.endswith(suffix):
            continue
        head = name[: -len(suffix)]
        if "." not in head:
            continue
        prefix, title = head.split(".", 1)
        if not prefix.isdigit():
            continue
        found[int(prefix)] = (name, title)
    if not found:
        return None
    chosen = int(number) if number is not None else max(found)
    if chosen not in found:
        return None
    name, title = found[chosen]
    rel = prof["task_dir"] + "/" + name
    return {"number": chosen, "name": title, "file": name, "rel": rel,
            "path": os.path.join(directory, name), "kind": "legacy",
            "links": {key: "" for key in _LINK_KEYS}}


def task_title(task: dict, text: str) -> str:
    """从任务文档 H1 取标题，去掉「任务 N：」前缀；取不到就用文件名里的名称。"""
    match = _H1_RE.search(text or "")
    if match:
        title = match.group(1).strip()
        title = re.sub(r"^(?:任务|Task)\s*\d+\s*[：:]\s*", "", title)
        if title:
            return title
    return task["name"]


def section(text: str, title: str):
    """取 `## <title>` 到下一个二级标题之间的正文；没有该章节返回 None。"""
    match = re.search(r"(?m)^##\s+%s\s*$" % re.escape(title), text or "")
    if not match:
        return None
    rest = text[match.end():]
    nxt = re.search(r"(?m)^##\s+", rest)
    return rest[: nxt.start()] if nxt else rest


def progress_path(root: str, config: dict) -> str:
    prof = doc_common.profile(language(config))
    return os.path.join(docs_root(root, config), *prof["memory_progress"].split("/"))


def replace_progress_section(root: str, config: dict, title: str, body: str) -> bool:
    """把进度记忆里某个二级章节的正文换成 body；章节不存在时不写。"""
    path = progress_path(root, config)
    text = read_text(path)
    if text is None:
        return False
    match = re.search(r"(?m)^##\s+%s\s*$" % re.escape(title), text)
    if not match:
        return False
    rest = text[match.end():]
    nxt = re.search(r"(?m)^##\s+", rest)
    tail = rest[nxt.start():] if nxt else ""
    new_text = text[: match.end()] + "\n\n" + body.rstrip("\n") + "\n\n" + tail
    write_text_atomic(path, new_text)
    return True


def next_progress_number(root: str, config: dict) -> int:
    """进度记忆里下一条「已执行」条目的编号：现有最大编号 + 1。

    进度条目的编号是全局顺序（与任务编号无关），必须接着现有最大编号，
    否则会撞号并被 M05 判成重复。
    """
    prof = doc_common.profile(language(config))
    text = read_text(progress_path(root, config)) or ""
    numbers = [0]
    for line in text.splitlines():
        for regex in prof["progress_entry_res"]:
            match = regex.match(line)
            if match:
                numbers.append(int(match.group(1)))
                break
    return max(numbers) + 1


def insert_progress_entry(root: str, config: dict, entry: str) -> bool:
    """把一条条目插到「已执行」章节正文的最前面。"""
    path = progress_path(root, config)
    text = read_text(path)
    if text is None:
        return False
    title = doc_common.profile(language(config))["progress_chapters"][2]
    match = re.search(r"(?m)^##\s+%s\s*$" % re.escape(title), text)
    if not match:
        return False
    rest = text[match.end():]
    nxt = re.search(r"(?m)^##\s+", rest)
    head, tail = (rest[: nxt.start()], rest[nxt.start():]) if nxt else (rest, "")
    # 章节正文可能以空行开头；统一规范成「标题 → 空行 → 新条目 → 空行 →
    # 旧条目 → 空行 → 下一个二级标题」，避免 close 一次多一空行。
    new_text = text[: match.end()] + "\n\n" + entry.rstrip("\n") + "\n"
    if head.strip():
        new_text += "\n" + head.strip("\n") + "\n"
    new_text += "\n" + tail if tail else ""
    write_text_atomic(path, new_text)
    return True


# ---------------------------------------------------------------------------
# 改动路径与检查
# ---------------------------------------------------------------------------

def git_output(root: str, *args):
    return doc_lint.git_output(root, *args)


def changed_paths(root: str, base_ref):
    """本轮改动（相对项目根、/ 分隔）：base..工作区 + 未跟踪文件。

    非 git 仓库或 base_ref 缺失时返回 None，调用方据此把依赖改动的检查降级。
    """
    if not base_ref:
        return None
    code, out, _err = git_output(root, "diff", "--name-only", base_ref)
    if code != 0:
        return None
    paths = [line.strip() for line in out.splitlines() if line.strip()]
    code, out, _err = git_output(root, "status", "--porcelain", "-z", "-uall")
    if code == 0:
        for record in out.split("\0"):
            if len(record) > 3:
                paths.append(record[3:])
    return sorted(set(doc_common.to_posix(path) for path in paths))


def _ignored(path: str, patterns) -> bool:
    return any(doc_common.fnmatch_path(path, pat) for pat in patterns)


def _rows(text: str):
    """markdown 表格的数据行（去掉表头与分隔线）。"""
    rows = []
    for line in (text or "").splitlines():
        line = line.strip()
        if not line.startswith("|"):
            continue
        cells = [cell.strip() for cell in line.strip("|").split("|")]
        if not cells or all(set(cell) <= set("-: ") for cell in cells):
            continue
        rows.append(cells)
    return rows[1:] if rows else rows          # 第一行是表头


def _has_date_since(text: str, start_date: str) -> bool:
    for row in _rows(text):
        for cell in row:
            for date in _DATE_RE.findall(cell)[:1]:
                if date >= start_date:
                    return True
    return False


def _mentions_task(text: str, task) -> bool:
    """正文是否指向该任务：任务 N、Task N 或 TASK-00N，或直接出现任务名称。"""
    if not task:
        return False
    number = task["number"]
    return bool(re.search(r"(?:任务|Task)\s*%d\b" % number, text or "")) \
        or bool(re.search(r"(?i)\bTASK[-\s]*0*%d\b" % number, text or "")) \
        or task["name"] in (text or "")


def _finding(findings, ident, level, ok, path, hint):
    findings.append({"id": ident, "level": level, "status": "pass" if ok else "fail",
                     "path": path, "hint": "" if ok else hint})


def check_project(root: str, config: dict, state: dict, task, closing=False):
    """按映射表检查产物，返回 findings 列表。

    level 为 error 的项影响退出码；warning 只提示（--strict 时升级）。
    closing=True 时额外检查「已执行」条目——它只在收尾那一刻才要求存在。
    """
    prof = doc_common.profile(language(config))
    flow = config.get("flow") if isinstance(config.get("flow"), dict) else {}
    findings = []
    task_text = read_text(task["path"]) if task else None

    # 1. 任务存在：旧任务文档查标题与索引登记；登记表任务没有任务文档，
    #    只查「正在执行」是否指向它（追溯链由后面的 trace-* 检查负责）。
    if task is None:
        findings.append({"id": "task-document", "level": "error", "status": "fail",
                         "path": "", "hint": messages.t("flow.hint.task_missing",
                                                        language(config))})
    else:
        if task.get("kind") != "registry":
            headings = [h.strip() for h in _H2_RE.findall(task_text or "")]
            # 模板标题可能带后缀（如「完成定义（DoD）」），用包含匹配避免把
            # 项目的正常写法判成缺标题。
            missing = [h for h in prof["task_headings"]
                       if not any(h in heading for heading in headings)]
            _finding(findings, "task-headings", "error", not missing, task["rel"],
                     messages.t("flow.hint.headings", language(config),
                                missing="、".join(missing)))

            # 2. 索引登记：索引文件里出现任务文档文件名即算登记
            index_path = os.path.join(docs_root(root, config),
                                      *prof["task_index"].split("/"))
            index_text = read_text(index_path) or ""
            _finding(findings, "task-index", "error", task["file"] in index_text,
                     prof["task_index"], messages.t("flow.hint.index", language(config)))

        # 3. 进度记忆「正在执行」指向本任务
        progress = read_text(progress_path(root, config)) or ""
        in_progress = section(progress, prof["progress_chapters"][0]) or ""
        _finding(findings, "progress-in-progress", "error",
                 _mentions_task(in_progress, task),
                 prof["memory_progress"],
                 messages.t("flow.hint.in_progress", language(config),
                            number=task["number"]))

        # 4. 追溯链：登记表里写了的需求 / 设计 / 用例 / 审核 / 计划路径
        #    必须真实存在。默认只提醒（trace_level=warning），配置成 error
        #    或 --strict 时才影响退出码；空单元格在解析阶段已经变成空串。
        if task.get("kind") == "registry":
            trace_level = "error" if flow.get("trace_level") == "error" else "warning"
            for key in _LINK_KEYS:
                rel = (task.get("links") or {}).get(key) or ""
                if not rel:
                    continue
                full = os.path.join(docs_root(root, config), *rel.split("/"))
                _finding(findings, "trace-" + key, trace_level, os.path.isfile(full),
                         rel, messages.t("flow.hint.trace_" + key, language(config)))

    # 改动路径：非 git 时下面几项降级
    changed = changed_paths(root, state.get("base_ref") if state else None)
    docs_rel = doc_common.to_posix(prof["docs_root"])
    guard_ignore = (config.get("guard") or {}).get("ignore") or []
    start_date = (state or {}).get("start_date") or time.strftime("%Y-%m-%d")

    if changed is None:
        findings.append({"id": "changes", "level": "warning", "status": "fail",
                         "path": "", "hint": messages.t("flow.hint.no_git", language(config))})
        code_changed, test_changed = None, None
    else:
        code_changed = [p for p in changed
                        if not p.startswith(docs_rel + "/") and not p.startswith(".doc-kit/")
                        and not _ignored(p, guard_ignore)]
        test_patterns = flow.get("test_paths") or []
        test_changed = [p for p in code_changed
                        if any(doc_common.fnmatch_path(p, pat) for pat in test_patterns)]

    modules = flow.get("modules") if isinstance(flow.get("modules"), list) else []
    if code_changed is not None and not modules:
        findings.append({"id": "modules", "level": "warning", "status": "fail",
                         "path": "", "hint": messages.t("flow.hint.no_modules",
                                                        language(config))})
    matched_modules = []
    for module in modules:
        if not isinstance(module, dict):
            continue
        name = module.get("name") or module.get("design") or "module"
        patterns = module.get("paths") or []
        matched = [p for p in (code_changed or [])
                   if any(doc_common.fnmatch_path(p, pat) for pat in patterns)]
        if not matched:
            continue
        matched_modules.append((name, module.get("design", "")))
        design_rel = module.get("design") or ""
        design_path = os.path.join(docs_root(root, config), *design_rel.split("/"))
        design_text = read_text(design_path)
        _finding(findings, "module-design:" + name, "error", design_text is not None,
                 design_rel, messages.t("flow.hint.module_design", language(config),
                                        name=name))
        if design_text is not None:
            log = section(design_text, prof["module_change_log_title"]) or ""
            _finding(findings, "module-log:" + name, "error",
                     _has_date_since(log, start_date) or _mentions_task(log, task),
                     design_rel, messages.t("flow.hint.module_log", language(config),
                                            name=name, date=start_date))
        test_design_text = read_text(os.path.join(
            docs_root(root, config), *prof["test_design"].split("/"))) or ""
        module_index = section(test_design_text, prof["test_design_module_title"]) or ""
        _finding(findings, "test-design:" + name, "warning", name in module_index,
                 prof["test_design"], messages.t("flow.hint.test_design",
                                                 language(config), name=name))

    if code_changed is not None:
        unmapped = []
        for path in code_changed:
            if not any(isinstance(m, dict) and any(
                    doc_common.fnmatch_path(path, pat) for pat in (m.get("paths") or []))
                    for m in modules):
                unmapped.append(path)
        if unmapped:
            findings.append({"id": "unmapped", "level": "warning", "status": "fail",
                             "path": ", ".join(unmapped[:5]),
                             "hint": messages.t("flow.hint.unmapped", language(config),
                                                count=len(unmapped))})

    # 7/8. 改了测试文件：用例执行记录必须有用例日期 >= 起点；测试日志提醒
    if test_changed:
        case_text = read_text(os.path.join(
            docs_root(root, config), *prof["test_case_log"].split("/"))) or ""
        _finding(findings, "case-log", "error", _has_date_since(case_text, start_date),
                 prof["test_case_log"], messages.t("flow.hint.case_log",
                                                   language(config), date=start_date))
        log_text = read_text(os.path.join(
            docs_root(root, config), *prof["test_log"].split("/"))) or ""
        _finding(findings, "test-log", "warning", _has_date_since(log_text, start_date),
                 prof["test_log"], messages.t("flow.hint.test_log",
                                              language(config), date=start_date))

    # 9. 测试报告：默认提醒，require_report 时升级为错误
    report_level = "error" if flow.get("require_report") else "warning"
    report_text = read_text(os.path.join(
        docs_root(root, config), *prof["test_report"].split("/"))) or ""
    report_section = section(report_text, prof["test_report_section"]) or ""
    _finding(findings, "test-report", report_level,
             bool(task) and _mentions_task(report_section, task),
             prof["test_report"], messages.t("flow.hint.report", language(config)))

    if flow.get("strict"):
        for item in findings:
            if item["level"] == "warning":
                item["level"] = "error"
    return findings


# ---------------------------------------------------------------------------
# 三个子命令
# ---------------------------------------------------------------------------

def _link_parts(task, language_code: str) -> list:
    """把任务关联路径渲染成「需求 `路径`」这样的片段列表，按固定顺序。"""
    links = (task or {}).get("links") or {}
    parts = []
    for key in _LINK_KEYS:
        path = links.get(key) or ""
        if path:
            parts.append(messages.t(
                "flow.progress.link_item", language_code,
                kind=messages.t(_LINK_KIND_KEYS[key], language_code), path=path))
    return parts


def _in_progress_body(task: dict, language_code: str) -> str:
    """生成「正在执行」正文：当前任务、关联路径、关注文件、待决策。"""
    if task.get("kind") == "registry":
        line = messages.t("flow.progress.line_registry", language_code,
                          number=task["number"], name=task["name"], path=task["rel"])
    else:
        line = messages.t("flow.progress.line", language_code,
                          number=task["number"], name=task["name"], path=task["rel"])
    parts = _link_parts(task, language_code)
    if parts:
        links_line = messages.t("flow.progress.links", language_code,
                                links=messages.t("flow.progress.link_sep",
                                                 language_code).join(parts))
    else:
        links_line = messages.t("flow.progress.no_links", language_code)
    files = messages.t("flow.progress.files", language_code)
    decisions = messages.t("flow.progress.decisions", language_code)
    return "\n".join([line, links_line, files, decisions])


def cmd_start(args) -> int:
    root = project_root(args.target)
    try:
        config = load_config(root)
    except doc_common.ConfigError as exc:
        print(messages.t("flow.err.config", doc_common.DEFAULT_LANGUAGE, error=exc),
              file=sys.stderr)
        return 2
    lang = language(config)
    task = discover_task(root, config, args.task)
    if task is None:
        print(messages.t("flow.err.no_task", lang, number=args.task), file=sys.stderr)
        return 2
    text = read_text(task["path"]) or ""
    # 登记表任务的标题直接来自表格；旧任务文档才从 H1 取。
    title = task["name"] if task.get("kind") == "registry" else task_title(task, text)
    code, out, _err = git_output(root, "rev-parse", "HEAD")
    base_ref = out.strip() if code == 0 and out.strip() else None
    state = {
        "version": STATE_VERSION,
        "task": task["number"],
        "task_doc": task["rel"],
        "name": task["name"],
        "title": title,
        "started_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "start_date": time.strftime("%Y-%m-%d"),
        "base_ref": base_ref,
        "language": lang,
    }
    save_state(root, state)
    if not replace_progress_section(root, config,
                                    doc_common.profile(lang)["progress_chapters"][0],
                                    _in_progress_body({"number": task["number"],
                                                       "name": title,
                                                       "rel": task["rel"],
                                                       "kind": task.get("kind", "legacy"),
                                                       "links": task.get("links") or {}}, lang)):
        print(messages.t("flow.err.no_progress", lang,
                         path=doc_common.profile(lang)["memory_progress"]),
              file=sys.stderr)
        return 2
    print(messages.t("flow.msg.started", lang, number=task["number"], name=title,
                     path=task["rel"]))
    if base_ref is None:
        print(messages.t("flow.msg.no_base", lang), file=sys.stderr)
    return 0


def _print_findings(findings, lang, json_mode=False) -> int:
    errors = [f for f in findings if f["level"] == "error" and f["status"] == "fail"]
    if json_mode:
        print(json.dumps(findings, ensure_ascii=False))
    else:
        for item in findings:
            if item["status"] == "pass":
                continue
            print(messages.t("flow.msg.finding", lang,
                             level=item["level"], artifact=item["id"],
                             path=item["path"], hint=item["hint"]))
        if errors:
            print(messages.t("flow.msg.failed", lang, count=len(errors)))
        else:
            print(messages.t("flow.msg.passed", lang))
    return 1 if errors else 0


def _state_for_check(root, config, args):
    """取检查用的状态与任务：优先读 start 记录，没有就按 --task/最大编号退化。

    退化状态没有 git 基线、起始日期按今天算；只做不依赖改动的检查。
    返回 (state, task)；找不到任务时返回 (None, None)。
    """
    state = load_state(root)
    if state is not None:
        return state, discover_task(root, config, state.get("task"))
    task = discover_task(root, config, args.task)
    if task is None:
        return None, None
    return {"task": task["number"], "task_doc": task["rel"], "name": task["name"],
            "start_date": time.strftime("%Y-%m-%d"), "base_ref": None,
            "language": language(config)}, task


def cmd_check(args) -> int:
    root = project_root(args.target)
    try:
        config = load_config(root)
    except doc_common.ConfigError as exc:
        print(messages.t("flow.err.config", doc_common.DEFAULT_LANGUAGE, error=exc),
              file=sys.stderr)
        return 2
    lang = language(config)
    state, task = _state_for_check(root, config, args)
    if state is None:
        print(messages.t("flow.err.state_missing", lang), file=sys.stderr)
        return 2
    findings = check_project(root, config, state, task)
    if args.strict:
        for item in findings:
            if item["level"] == "warning":
                item["level"] = "error"
    return _print_findings(findings, lang, args.json)


def cmd_close(args) -> int:
    root = project_root(args.target)
    try:
        config = load_config(root)
    except doc_common.ConfigError as exc:
        print(messages.t("flow.err.config", doc_common.DEFAULT_LANGUAGE, error=exc),
              file=sys.stderr)
        return 2
    lang = language(config)
    state = load_state(root)
    if state is None:
        print(messages.t("flow.err.state_missing", lang), file=sys.stderr)
        return 2
    task = discover_task(root, config, state.get("task"))
    findings = check_project(root, config, state, task)
    code = _print_findings(findings, lang, args.json)
    if code != 0:
        return code
    title = state.get("title") or (task["name"] if task else "")
    task_number = state.get("task")
    date = time.strftime("%Y-%m-%d")
    number = next_progress_number(root, config)
    registry = bool(task and task.get("kind") == "registry")
    if lang == "en":
        full_title = ("TASK-%03d: %s" % (task_number, title)) if registry \
            else ("Task %d: %s" % (task_number, title))
        entry = "- %d (%s) **%s**\n  **Conclusion**: (to be filled)\n  **Verification**: (to be filled)\n" % (
            number, date, full_title)
    else:
        full_title = ("TASK-%03d：%s" % (task_number, title)) if registry \
            else ("任务 %d：%s" % (task_number, title))
        entry = "- %d（%s）**%s**\n  **结论**：（待补充）\n  **验证**：（待补充）\n" % (
            number, date, full_title)
    parts = _link_parts(task or {}, lang)
    if parts:
        entry += messages.t("flow.progress.entry_links", lang,
                            links=messages.t("flow.progress.link_sep", lang).join(parts))
    if not insert_progress_entry(root, config, entry):
        print(messages.t("flow.err.no_progress", lang,
                         path=doc_common.profile(lang)["memory_progress"]),
              file=sys.stderr)
        return 2
    clear_state(root)
    print(messages.t("flow.msg.closed", lang, number=task_number, date=date))
    return 0


def cmd_context(args) -> int:
    """按代码路径输出「改这个模块前该读哪些文档」。

    先按 `flow.modules[].paths` 匹配模块；再取当前任务的追溯链接。匹配到
    模块时用模块的详细设计覆盖任务里的设计路径。没有模块命中时只提示，
    仍返回 0；`--json` 时输出固定结构的 JSON。
    """
    root = project_root(args.target)
    try:
        config = load_config(root)
    except doc_common.ConfigError as exc:
        print(messages.t("flow.err.config", doc_common.DEFAULT_LANGUAGE, error=exc),
              file=sys.stderr)
        return 2
    lang = language(config)
    flow = config.get("flow") if isinstance(config.get("flow"), dict) else {}
    modules = flow.get("modules") if isinstance(flow.get("modules"), list) else []
    # 路径统一成相对项目根的 POSIX 形式，映射表与 git 输出使用同一口径。
    # 相对路径按项目根解释，不按当前工作目录解释，避免测试 / 钩子在不同
    # 目录下调用时给出不同的匹配结果。
    given = args.path
    if not os.path.isabs(given):
        given = os.path.join(root, given)
    rel = doc_common.to_posix(os.path.relpath(os.path.abspath(given), root))
    matched = None
    for module in modules:
        if not isinstance(module, dict):
            continue
        if any(doc_common.fnmatch_path(rel, pattern)
               for pattern in (module.get("paths") or [])):
            matched = module
            break
    state, task = _state_for_check(root, config, args)
    links = dict(task.get("links") or {}) if task else {}
    if matched and matched.get("design"):
        links["design"] = matched.get("design")

    if getattr(args, "json", False):
        data = {
            "path": rel,
            "module": (matched or {}).get("name") or "",
            "task": ({"number": task["number"], "title": task["name"]}
                     if task else None),
            "links": links,
        }
        print(json.dumps(data, ensure_ascii=False))
        return 0

    if matched is None:
        print(messages.t("flow.msg.context_no_module", lang, path=rel))
        return 0
    # 固定顺序：任务、模块、需求、设计、用例、审核、计划。
    if task:
        print(messages.t("flow.msg.context", lang,
                         number=task["number"], title=task["name"]))
    else:
        print(messages.t("flow.msg.context_no_task", lang))
    print(messages.t("flow.msg.context_module", lang,
                     name=matched.get("name") or matched.get("design") or "module"))
    for key in _LINK_KEYS:
        path = links.get(key) or ""
        if path:
            print(messages.t("flow.msg.context_link", lang,
                             kind=messages.t(_LINK_KIND_KEYS[key], lang), path=path))
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="doc-kit flow",
                                     description="任务开始 / 检查 / 收尾")
    sub = parser.add_subparsers(dest="command", required=True)

    start = sub.add_parser("start", help="记录当前任务并重写「正在执行」")
    start.add_argument("--task", type=int, default=None, help="任务编号；默认取最大编号")
    start.add_argument("--target", default=".", help="项目根，默认当前目录")

    check = sub.add_parser("check", help="按映射表检查产物")
    check.add_argument("--task", type=int, default=None)
    check.add_argument("--target", default=".")
    check.add_argument("--json", action="store_true")
    check.add_argument("--strict", action="store_true",
                       help="把提醒升级为错误（也可在 config.flow.strict 打开）")

    close = sub.add_parser("close", help="检查通过后写「已执行」并清除状态")
    close.add_argument("--task", type=int, default=None)
    close.add_argument("--target", default=".")
    close.add_argument("--json", action="store_true")

    context = sub.add_parser("context", help="按代码路径查关联文档")
    context.add_argument("path", help="代码路径（相对项目根或绝对路径）")
    context.add_argument("--task", type=int, default=None)
    context.add_argument("--target", default=".")
    context.add_argument("--json", action="store_true")
    return parser


def main(argv=None) -> int:
    doc_common.reconfigure_stdio()
    args = build_parser().parse_args(argv)
    if args.command == "start":
        return cmd_start(args)
    if args.command == "close":
        return cmd_close(args)
    if args.command == "context":
        return cmd_context(args)
    return cmd_check(args)


if __name__ == "__main__":
    sys.exit(main())
