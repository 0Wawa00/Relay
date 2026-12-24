"""Deterministic, in-memory checks. Submitted code is never executed."""

import ast
import json
import re
from dataclasses import asdict, dataclass
from typing import Any


@dataclass(frozen=True)
class Finding:
    code: str
    line: int
    message: str
    blocking: bool = True


def _unique(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result: dict[str, object] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("JSON 中有重复的键")
        result[key] = value
    return result


def _invalid_number(_: str) -> None:
    raise ValueError("JSON 含有无效数值")


def inspect_copy(name: str, source: str) -> list[dict[str, Any]]:
    issues: list[Finding] = []
    lines = source.splitlines()
    for number, line in enumerate(lines, 1):
        if re.match(r"^(<<<<<<< |=======\s*$|>>>>>>> )", line):
            issues.append(Finding("conflict", number, "仍有未处理的合并冲突标记"))
        if len(issues) >= 50:
            break
    suffix = name.lower().rsplit(".", 1)[-1]
    if suffix == "json":
        try:
            json.loads(
                source, object_pairs_hook=_unique, parse_constant=_invalid_number
            )
        except json.JSONDecodeError as exc:
            issues.append(
                Finding(
                    "json", exc.lineno, f"JSON 格式错误 · 第 {exc.colno} 列 · {exc.msg}"
                )
            )
        except ValueError as exc:
            issues.append(Finding("json", 1, str(exc)))
        except RecursionError:
            issues.append(Finding("depth", 1, "JSON 层级过深，无法检查"))
    if suffix == "py":
        try:
            tree = ast.parse(source)
        except SyntaxError as exc:
            issues.append(
                Finding("syntax", exc.lineno or 1, f"Python 语法错误 · {exc.msg}")
            )
        except (RecursionError, ValueError):
            issues.append(Finding("syntax", 1, "无法解析 Python 文件"))
        else:
            for node in ast.walk(tree):
                if isinstance(node, ast.ExceptHandler) and node.type is None:
                    issues.append(
                        Finding(
                            "except",
                            node.lineno,
                            "捕获了全部异常，建议明确异常类型",
                            False,
                        )
                    )
                    break
    trailing = [i for i, line in enumerate(lines, 1) if line.endswith((" ", "\t"))]
    if trailing:
        issues.append(
            Finding("spaces", trailing[0], f"{len(trailing)} 行含行尾空白", False)
        )
    if not source.endswith("\n"):
        issues.append(Finding("newline", len(lines) or 1, "文件末尾缺少换行", False))
    return [asdict(issue) for issue in issues]


def normalize_copy(name: str, source: str) -> str:
    # Preserve significant whitespace in Markdown, strings and multiline literals.
    ending = "\r\n" if "\r\n" in source else "\n"
    if name.lower().endswith((".txt", ".json")):
        source = re.sub(r"[ \t]+(?=\r?$)", "", source, flags=re.MULTILINE)
    return source if source.endswith("\n") else source + ending
