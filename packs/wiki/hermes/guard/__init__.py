"""Fail-closed Hermes Agent guard plugin for CedarLoom knowledge vaults.

Uses only the Python 3 standard library so it imports cleanly in any Hermes
virtualenv. Both hooks wrap their bodies in ``try/except BaseException`` and
always return a non-empty ``message`` when blocking (Hermes ignores a block
directive with an empty message, and ``pre_llm_call`` fails open on unhandled
exceptions).
"""

from __future__ import annotations

import json
import os
import re
import shlex
from typing import Any

_ALLOWED_TOOLS = frozenset({"read_file", "search_files", "terminal", "write_file", "patch"})
_ALLOWED_PLATFORMS = frozenset({"", "cli", "cron", "local"})
_ALLOWED_MODES = frozenset({"personal", "team"})

_STANDARD_BIN_DIRS = frozenset({"/bin", "/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"})

_BLOCKED_EXECUTABLES = frozenset(
    {
        "bash",
        "chmod",
        "chown",
        "curl",
        "dash",
        "dd",
        "env",
        "eval",
        "exec",
        "fish",
        "ln",
        "nc",
        "ncat",
        "node",
        "nodejs",
        "printenv",
        "python",
        "python3",
        "rsync",
        "scp",
        "sh",
        "source",
        "ssh",
        "su",
        "sudo",
        "tee",
        "wget",
        "zsh",
    }
)

_GIT_ALLOWED_SUBCOMMANDS = frozenset(
    {"status", "diff", "log", "show", "branch", "switch", "pull", "push", "fetch", "ls-files", "grep"}
)
_GIT_BLOCKED_SUBCOMMANDS = frozenset(
    {"commit", "config", "remote", "add", "rm", "mv", "reset", "checkout", "clean", "tag"}
)
_READ_ONLY_UTILS = frozenset({"rg", "grep", "find", "ls", "cat", "cmp", "shasum", "sha256sum"})
_FIND_BLOCKED_FLAGS = frozenset({"-exec", "-execdir", "-ok", "-okdir", "-delete"})

_PATH_ARG_KEYS = (
    "path",
    "file_path",
    "target_path",
    "filename",
    "file",
    "destination",
    "dest",
)
_READ_PATH_ARG_KEYS = _PATH_ARG_KEYS + ("directory", "dir", "root")

_SKIP_LINE_RE = re.compile(r"^Skip:\s*(.*\S)", re.IGNORECASE)
_STANDALONE_AMP_RE = re.compile(r"(?<!&)&(?!&)|&&&")
_RAW_FORBIDDEN_SUBSTRINGS = ("\n", "\r", "\x00", "`", "$(", "<(", ">(", ">", "<", ";", "|")

# Linear-time secret patterns: 11 matching origin/main:src/core/screen.ts plus 5 additions.
_SECRET_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("private key", re.compile(r"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----")),
    ("AWS access key", re.compile(r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b")),
    ("Google API key", re.compile(r"AIza[0-9A-Za-z_-]{35}")),
    ("GitHub token", re.compile(r"gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{20,}")),
    ("GitLab token", re.compile(r"glpat-[A-Za-z0-9_-]{20}")),
    ("Slack token", re.compile(r"(?:xox[abposr]|xapp)-\d+-[A-Za-z0-9-]{8,}")),
    ("Slack webhook", re.compile(r"/services/T[A-Z0-9]{8,}/B[A-Z0-9]{8,}/[A-Za-z0-9]{20,}")),
    ("Stripe secret key", re.compile(r"[sr]k_live_[A-Za-z0-9]{20,}")),
    ("Anthropic API key", re.compile(r"sk-ant-[A-Za-z0-9_-]{20,}")),
    ("OpenAI API key", re.compile(r"sk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}")),
    (
        "URL with password",
        re.compile(
            r"://[^\s/?#@:\"<>{|\[\]]*:"
            r"(?!\$\([A-Z_][A-Z0-9_]*\)@|\$[A-Z_][A-Z0-9_]*@|\*+@)"
            r"[^\s/?#@\"<>{|\[\]]+@"
        ),
    ),
    ("npm token", re.compile(r"\bnpm_[A-Za-z0-9]{36}\b")),
    ("PyPI token", re.compile(r"\bpypi-[A-Za-z0-9_-]{32,}\b")),
    ("JWT", re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b")),
    ("Bearer token", re.compile(r"\bBearer\s+[A-Za-z0-9._~+/-]{24,}={0,2}\b")),
    (
        "generic secret assignment",
        re.compile(
            r"(?i)\b(?:api[_-]?key|secret|token)\b[ \t]*[:=][ \t]*[\"']?"
            r"(?!\$[A-Za-z_{]|<[^>]+>|\*{4,})[A-Za-z0-9._~+/=-]{16,}[\"']?"
        ),
    ),
)

# Cache parsed rules.md Skip: terms keyed by resolved rules.md path -> (mtime_ns, terms).
_RULES_CACHE: dict[str, tuple[int, tuple[str, ...]]] = {}


class _GuardConfigError(RuntimeError):
    """Raised when CVAULT_HOME/config.json is missing or invalid."""


def _block(message: str) -> dict[str, str]:
    text = message.strip() if isinstance(message, str) else ""
    if not text:
        text = "cedarloom-guard blocked action"
    return {"action": "block", "message": text}


def _get_hermes_home() -> str:
    raw = os.environ.get("HERMES_HOME") or os.path.join("~", ".hermes")
    return os.path.realpath(os.path.expanduser(raw))


def _get_cvault_home() -> str:
    raw = os.environ.get("CVAULT_HOME") or os.path.join("~", ".config", "cvault")
    return os.path.expanduser(raw)


def _load_config() -> tuple[str, str]:
    """Return ``(vault_realpath, mode)`` or raise ``_GuardConfigError``."""
    config_path = os.path.join(_get_cvault_home(), "config.json")
    try:
        with open(config_path, "r", encoding="utf-8") as handle:
            data = json.load(handle)
    except OSError as exc:
        raise _GuardConfigError(f"cannot read config.json: {type(exc).__name__}") from exc
    except json.JSONDecodeError as exc:
        raise _GuardConfigError("config.json is malformed JSON") from exc

    if not isinstance(data, dict):
        raise _GuardConfigError("config.json root must be an object")

    vault = data.get("vault")
    mode = data.get("mode")
    if not isinstance(vault, str) or not vault.strip() or "\x00" in vault:
        raise _GuardConfigError("config.json field 'vault' must be a non-empty string")
    if not isinstance(mode, str) or mode not in _ALLOWED_MODES:
        raise _GuardConfigError("config.json field 'mode' must be 'personal' or 'team'")

    return os.path.realpath(os.path.expanduser(vault)), mode


def _load_skip_terms(vault_real: str) -> tuple[str, ...]:
    """Load and cache lowercase ``Skip:`` terms from ``<vault>/rules.md`` by mtime_ns."""
    rules_path = os.path.realpath(os.path.join(vault_real, "rules.md"))
    try:
        stat = os.stat(rules_path)
    except FileNotFoundError:
        _RULES_CACHE.pop(rules_path, None)
        return ()

    cached = _RULES_CACHE.get(rules_path)
    if cached is not None and cached[0] == stat.st_mtime_ns:
        return cached[1]

    with open(rules_path, "r", encoding="utf-8") as handle:
        content = handle.read().lstrip("\ufeff")

    terms: list[str] = []
    for line in content.splitlines():
        match = _SKIP_LINE_RE.match(line)
        if match:
            terms.append(match.group(1).lower())

    result = tuple(terms)
    _RULES_CACHE[rules_path] = (stat.st_mtime_ns, result)
    return result


def _is_within(child: str, parent: str) -> bool:
    try:
        return os.path.commonpath([child, parent]) == parent
    except ValueError:
        return False


def _path_parts(path: str) -> tuple[str, ...]:
    normalized = os.path.normpath(path)
    return tuple(part for part in normalized.split(os.sep) if part)


def _has_skills_component(raw_path: str, real_path: str) -> bool:
    expanded = os.path.abspath(os.path.expanduser(raw_path))
    return "skills" in _path_parts(expanded) or "skills" in _path_parts(real_path)


def _is_hermes_env(raw_path: str, hermes_home: str) -> bool:
    if "\x00" in raw_path:
        return True
    env_real = os.path.join(hermes_home, ".env")
    real = os.path.realpath(os.path.expanduser(raw_path))
    if _is_within(real, env_real):
        return True
    expanded = os.path.abspath(os.path.expanduser(raw_path))
    if os.path.basename(expanded) == ".env" and _is_within(expanded, hermes_home):
        return True
    return False


def _is_protected_write_path(raw_path: str, real_path: str, hermes_home: str, vault_real: str) -> str | None:
    if _has_skills_component(raw_path, real_path):
        return "skills directory"
    protected = (
        ("HERMES_HOME/plugins", os.path.join(hermes_home, "plugins")),
        ("HERMES_HOME/config.yaml", os.path.join(hermes_home, "config.yaml")),
        ("HERMES_HOME/scripts", os.path.join(hermes_home, "scripts")),
        ("HERMES_HOME/.env", os.path.join(hermes_home, ".env")),
        ("vault/.git/hooks", os.path.join(vault_real, ".git", "hooks")),
    )
    expanded = os.path.abspath(os.path.expanduser(raw_path))
    for label, target in protected:
        if _is_within(real_path, target) or _is_within(expanded, target):
            return label
    return None


def _extract_paths(args: dict[str, Any], keys: tuple[str, ...]) -> list[str]:
    found: list[str] = []
    for key in keys:
        if key not in args:
            continue
        value = args[key]
        if value is None:
            continue
        if not isinstance(value, str):
            raise ValueError(f"path argument {key!r} must be a string")
        found.append(value)
    if "paths" in args and args["paths"] is not None:
        raw_paths = args["paths"]
        if not isinstance(raw_paths, list) or not all(isinstance(item, str) for item in raw_paths):
            raise ValueError("path argument 'paths' must be a list of strings")
        found.extend(raw_paths)
    return found


def _check_read_tool(args: Any, hermes_home: str) -> dict[str, str] | None:
    if args is None:
        return None
    if not isinstance(args, dict):
        return _block("cedarloom-guard blocked read: args must be an object")
    try:
        paths = _extract_paths(args, _READ_PATH_ARG_KEYS)
    except ValueError as exc:
        return _block(f"cedarloom-guard blocked read: {exc}")
    for raw_path in paths:
        if raw_path and _is_hermes_env(raw_path, hermes_home):
            return _block("cedarloom-guard blocked read of protected .env file")
    return None


def _check_write_tool(args: Any, hermes_home: str) -> dict[str, str] | None:
    try:
        vault_real, _mode = _load_config()
    except _GuardConfigError as exc:
        return _block(f"cedarloom-guard blocked write: {exc}")

    # Keep rules.md cache warm when present.
    _load_skip_terms(vault_real)

    if not isinstance(args, dict):
        return _block("cedarloom-guard blocked write: args must be an object")
    try:
        paths = _extract_paths(args, _PATH_ARG_KEYS)
    except ValueError as exc:
        return _block(f"cedarloom-guard blocked write: {exc}")
    if not paths:
        return _block("cedarloom-guard blocked write: missing path argument")

    inbox_real = os.path.realpath(os.path.join(vault_real, "inbox"))
    archive_real = os.path.realpath(os.path.join(vault_real, "archive"))

    for raw_path in paths:
        if not raw_path.strip() or "\x00" in raw_path:
            return _block("cedarloom-guard blocked write: invalid path")
        real_path = os.path.realpath(os.path.expanduser(raw_path))
        protected = _is_protected_write_path(raw_path, real_path, hermes_home, vault_real)
        if protected is not None:
            return _block(f"cedarloom-guard blocked write to protected path ({protected})")
        in_inbox = _is_within(real_path, inbox_real) and real_path != inbox_real
        in_archive = _is_within(real_path, archive_real) and real_path != archive_real
        if not (in_inbox or in_archive):
            return _block("cedarloom-guard blocked write: only vault inbox/ and archive/ are writable")
    return None


def _split_and_segments(command: str) -> list[str]:
    """Split a shell command on unquoted ``&&``. Raises ValueError on unclosed quotes."""
    segments: list[str] = []
    buf: list[str] = []
    quote: str | None = None
    escaped = False
    index = 0
    length = len(command)

    while index < length:
        ch = command[index]
        if escaped:
            buf.append(ch)
            escaped = False
            index += 1
            continue
        if quote == "'":
            buf.append(ch)
            if ch == "'":
                quote = None
            index += 1
            continue
        if quote == '"':
            buf.append(ch)
            if ch == "\\":
                escaped = True
            elif ch == '"':
                quote = None
            index += 1
            continue
        if ch == "\\":
            buf.append(ch)
            escaped = True
            index += 1
            continue
        if ch in ("'", '"'):
            buf.append(ch)
            quote = ch
            index += 1
            continue
        if ch == "&" and index + 1 < length and command[index + 1] == "&":
            segments.append("".join(buf))
            buf = []
            index += 2
            continue
        buf.append(ch)
        index += 1

    if quote is not None or escaped:
        raise ValueError("unclosed quote or trailing escape")
    segments.append("".join(buf))
    return segments


def _arg_hits_forbidden_target(arg: str, hermes_home: str, vault_real: str) -> str | None:
    if "\x00" in arg:
        return "invalid NUL byte"
    env_real = os.path.join(hermes_home, ".env")
    env_raw = os.path.join(os.path.expanduser(os.environ.get("HERMES_HOME") or "~/.hermes"), ".env")
    normalized = arg.replace("\\", "/")
    if (
        normalized == ".env"
        or normalized.endswith("/.env")
        or "/.env/" in normalized
        or env_real in arg
        or env_raw in arg
    ):
        return ".env"
    if "plugins/" in normalized or normalized == "plugins" or normalized.endswith("/plugins"):
        return "plugins/"
    if "config.yaml" in normalized:
        return "config.yaml"
    if ".git/hooks" in normalized:
        return ".git/hooks"
    if arg and not arg.startswith("-"):
        real = os.path.realpath(os.path.expanduser(arg))
        if _is_within(real, env_real):
            return ".env"
        if _is_within(real, os.path.join(hermes_home, "plugins")):
            return "plugins/"
        if _is_within(real, os.path.join(hermes_home, "config.yaml")):
            return "config.yaml"
        if _is_within(real, os.path.join(vault_real, ".git", "hooks")):
            return ".git/hooks"
    return None


def _resolve_executable(token: str) -> str | None:
    if not token or "\x00" in token:
        return None
    if "/" in token:
        parent = os.path.dirname(token)
        if parent not in _STANDARD_BIN_DIRS:
            return None
        name = os.path.basename(token)
    else:
        name = token
    if name in _BLOCKED_EXECUTABLES:
        return None
    return name


def _check_git_segment(tokens: list[str]) -> dict[str, str] | None:
    args = tokens[1:]
    if not args:
        return _block("cedarloom-guard blocked git: missing subcommand")
    index = 0
    while index < len(args) and args[index].startswith("-"):
        flag = args[index]
        if flag == "--no-pager":
            index += 1
            continue
        return _block(f"cedarloom-guard blocked git global flag: {flag}")
    if index >= len(args):
        return _block("cedarloom-guard blocked git: missing subcommand")
    subcmd = args[index]
    if subcmd in _GIT_BLOCKED_SUBCOMMANDS or subcmd not in _GIT_ALLOWED_SUBCOMMANDS:
        return _block(f"cedarloom-guard blocked git subcommand: {subcmd}")
    rest = args[index + 1 :]
    for pos, tok in enumerate(rest):
        if tok == "--no-verify" or tok.startswith("--config-env") or tok.startswith("--exec-path"):
            return _block(f"cedarloom-guard blocked git option: {tok}")
        if tok == "-c" and subcmd not in ("switch", "branch"):
            return _block("cedarloom-guard blocked git option: -c")
        if tok == "-c" and pos + 1 < len(rest) and "=" in rest[pos + 1]:
            return _block("cedarloom-guard blocked git config override")
        if "core.hooksPath" in tok:
            return _block("cedarloom-guard blocked git core.hooksPath override")
        if subcmd == "grep" and (
            tok.startswith("-O")
            or tok.startswith("--open-files-in-pager")
            or tok == "--no-index"
            or tok.startswith("--textconv")
        ):
            return _block(f"cedarloom-guard blocked git grep option: {tok}")
    return None


def _check_readonly_util(exe: str, tokens: list[str], hermes_home: str, vault_real: str) -> dict[str, str] | None:
    env_real = os.path.join(hermes_home, ".env")
    git_real = os.path.join(vault_real, ".git")
    after_double_dash = False
    for tok in tokens[1:]:
        if not after_double_dash and tok == "--":
            after_double_dash = True
            continue
        if not after_double_dash and tok.startswith("-"):
            if exe == "find" and tok in _FIND_BLOCKED_FLAGS:
                return _block(f"cedarloom-guard blocked find option: {tok}")
            if exe == "rg" and (tok == "--pre" or tok.startswith("--pre=")):
                return _block("cedarloom-guard blocked rg preprocessor option")
            if "=" in tok:
                _, value = tok.split("=", 1)
                if value:
                    candidate_real = os.path.realpath(os.path.expanduser(value))
                    if _is_within(candidate_real, env_real) or _is_within(candidate_real, git_real):
                        return _block(f"cedarloom-guard blocked {exe} access to protected path")
            continue
        normalized = tok.replace("\\", "/")
        if normalized == ".env" or normalized.endswith("/.env"):
            return _block(f"cedarloom-guard blocked {exe} access to .env")
        if normalized == ".git" or normalized.startswith(".git/") or "/.git/" in normalized or normalized.endswith("/.git"):
            return _block(f"cedarloom-guard blocked {exe} access to .git")
        real = os.path.realpath(os.path.expanduser(tok))
        if _is_within(real, env_real):
            return _block(f"cedarloom-guard blocked {exe} access to .env")
        if _is_within(real, git_real):
            return _block(f"cedarloom-guard blocked {exe} access to .git")
    return None


def _check_mv_segment(tokens: list[str], hermes_home: str, vault_real: str) -> dict[str, str] | None:
    positionals: list[str] = []
    after_double_dash = False
    for tok in tokens[1:]:
        if not after_double_dash and tok == "--":
            after_double_dash = True
            continue
        if not after_double_dash and tok.startswith("-"):
            if tok in ("-n", "-v", "--no-clobber", "--verbose"):
                continue
            return _block(f"cedarloom-guard blocked mv option: {tok}")
        positionals.append(tok)
    if len(positionals) != 2:
        return _block("cedarloom-guard blocked mv: requires exactly source and destination")

    inbox_real = os.path.realpath(os.path.join(vault_real, "inbox"))
    archive_real = os.path.realpath(os.path.join(vault_real, "archive"))

    for idx, raw_path in enumerate(positionals):
        real_path = os.path.realpath(os.path.expanduser(raw_path))
        protected = _is_protected_write_path(raw_path, real_path, hermes_home, vault_real)
        if protected is not None:
            return _block(f"cedarloom-guard blocked mv touching protected path ({protected})")
        in_inbox = _is_within(real_path, inbox_real)
        in_archive = _is_within(real_path, archive_real)
        if not (in_inbox or in_archive):
            return _block("cedarloom-guard blocked mv: paths must stay inside vault inbox/ or archive/")
        if idx == 0 and real_path in (inbox_real, archive_real):
            return _block("cedarloom-guard blocked mv: cannot move inbox/ or archive/ root")
    return None


def _check_rm_segment(tokens: list[str], hermes_home: str, vault_real: str) -> dict[str, str] | None:
    positionals: list[str] = []
    after_double_dash = False
    for tok in tokens[1:]:
        if not after_double_dash and tok == "--":
            after_double_dash = True
            continue
        if not after_double_dash and tok.startswith("-"):
            return _block(f"cedarloom-guard blocked rm option: {tok}")
        positionals.append(tok)
    if len(positionals) != 1:
        return _block("cedarloom-guard blocked rm: requires exactly one file path")

    target = positionals[0]
    inbox_real = os.path.realpath(os.path.join(vault_real, "inbox"))
    real_path = os.path.realpath(os.path.expanduser(target))
    parent_real = os.path.realpath(os.path.dirname(os.path.abspath(os.path.expanduser(target))))
    protected = _is_protected_write_path(target, real_path, hermes_home, vault_real)
    if protected is not None:
        return _block(f"cedarloom-guard blocked rm on protected path ({protected})")
    if not (_is_within(real_path, inbox_real) and real_path != inbox_real):
        return _block("cedarloom-guard blocked rm: target must be inside vault inbox/")
    if not _is_within(parent_real, inbox_real):
        return _block("cedarloom-guard blocked rm: target parent must be inside vault inbox/")
    return None


def _check_mkdir_segment(tokens: list[str], hermes_home: str, vault_real: str) -> dict[str, str] | None:
    positionals: list[str] = []
    after_double_dash = False
    for tok in tokens[1:]:
        if not after_double_dash and tok == "--":
            after_double_dash = True
            continue
        if not after_double_dash and tok.startswith("-"):
            if tok in ("-p", "--parents"):
                continue
            return _block(f"cedarloom-guard blocked mkdir option: {tok}")
        positionals.append(tok)
    if not positionals:
        return _block("cedarloom-guard blocked mkdir: requires at least one directory path")

    inbox_root = os.path.join(vault_real, "inbox")
    archive_root = os.path.join(vault_real, "archive")

    for raw_path in positionals:
        real_path = os.path.realpath(os.path.expanduser(raw_path))
        protected = _is_protected_write_path(raw_path, real_path, hermes_home, vault_real)
        if protected is not None:
            return _block(f"cedarloom-guard blocked mkdir touching protected path ({protected})")
        if not (_is_within(real_path, inbox_root) or _is_within(real_path, archive_root)):
            return _block("cedarloom-guard blocked mkdir: paths must stay inside vault inbox/ or archive/")
    return None


def _check_terminal_segment(
    segment: str, mode: str, hermes_home: str, vault_real: str
) -> dict[str, str] | None:
    if not segment.strip():
        return _block("cedarloom-guard blocked terminal: empty command segment")
    try:
        tokens = shlex.split(segment, posix=True)
    except ValueError as exc:
        return _block(f"cedarloom-guard blocked terminal: invalid shell syntax ({exc})")
    if not tokens:
        return _block("cedarloom-guard blocked terminal: empty command")

    exe = _resolve_executable(tokens[0])
    if exe is None:
        return _block(f"cedarloom-guard blocked executable: {tokens[0]}")

    for arg in tokens[1:]:
        hit = _arg_hits_forbidden_target(arg, hermes_home, vault_real)
        if hit is not None:
            return _block(f"cedarloom-guard blocked terminal argument referencing {hit}")

    if exe == "cvault":
        return None
    if exe == "git":
        return _check_git_segment(tokens)
    if exe == "gh":
        if mode != "team":
            return _block("cedarloom-guard blocked gh: only allowed in team mode")
        if len(tokens) < 2 or tokens[1] != "pr":
            return _block("cedarloom-guard blocked gh: only 'gh pr' is allowed")
        return None
    if exe in _READ_ONLY_UTILS:
        return _check_readonly_util(exe, tokens, hermes_home, vault_real)
    if exe == "mv":
        return _check_mv_segment(tokens, hermes_home, vault_real)
    if exe == "mkdir":
        return _check_mkdir_segment(tokens, hermes_home, vault_real)
    if exe == "rm":
        return _check_rm_segment(tokens, hermes_home, vault_real)

    return _block(f"cedarloom-guard blocked executable: {exe}")


def _check_terminal_tool(args: Any, hermes_home: str) -> dict[str, str] | None:
    try:
        vault_real, mode = _load_config()
    except _GuardConfigError as exc:
        return _block(f"cedarloom-guard blocked terminal: {exc}")

    # Keep rules.md cache warm when present.
    _load_skip_terms(vault_real)

    if not isinstance(args, dict):
        return _block("cedarloom-guard blocked terminal: args must be an object")

    command = args.get("command") if "command" in args else args.get("cmd")
    if not isinstance(command, str) or not command.strip():
        return _block("cedarloom-guard blocked terminal: command must be a non-empty string")

    for forbidden in _RAW_FORBIDDEN_SUBSTRINGS:
        if forbidden in command:
            return _block("cedarloom-guard blocked terminal: forbidden shell operator")
    if _STANDALONE_AMP_RE.search(command):
        return _block("cedarloom-guard blocked terminal: backgrounding operator '&' is forbidden")

    try:
        segments = _split_and_segments(command)
    except ValueError as exc:
        return _block(f"cedarloom-guard blocked terminal: {exc}")

    for segment in segments:
        verdict = _check_terminal_segment(segment, mode, hermes_home, vault_real)
        if verdict is not None:
            return verdict
    return None


def _on_pre_tool_call(tool_name: str = "", args: Any = None, **_: Any) -> dict[str, str] | None:
    try:
        if not isinstance(tool_name, str) or tool_name not in _ALLOWED_TOOLS:
            return _block(f"cedarloom-guard blocked tool: {tool_name!r}")
        hermes_home = _get_hermes_home()
        if tool_name in ("read_file", "search_files"):
            return _check_read_tool(args, hermes_home)
        if tool_name in ("write_file", "patch"):
            return _check_write_tool(args, hermes_home)
        if tool_name == "terminal":
            return _check_terminal_tool(args, hermes_home)
        return _block(f"cedarloom-guard blocked tool: {tool_name!r}")
    except BaseException as exc:
        return _block(f"cedarloom-guard failed closed: {type(exc).__name__}")


def _on_pre_llm_call(
    user_message: str = "",
    conversation_history: Any = None,
    model: str = "",
    platform: str = "",
    **_: Any,
) -> dict[str, str] | None:
    try:
        _ = conversation_history
        plat = "" if platform is None else platform
        if not isinstance(plat, str) or plat.strip().lower() not in _ALLOWED_PLATFORMS:
            return _block(f"cedarloom-guard blocked platform: {plat!r}")

        msg = "" if user_message is None else user_message
        if not isinstance(msg, str):
            return _block("cedarloom-guard blocked prompt: user_message must be a string")

        for kind, pattern in _SECRET_PATTERNS:
            if pattern.search(msg):
                return _block(f"cedarloom-guard blocked prompt: detected likely {kind}")

        allowed_raw = os.environ.get("CVAULT_ALLOWED_MODELS", "")
        allowed_models = {item.strip() for item in allowed_raw.split(",") if item.strip()}
        if allowed_models:
            if model is not None and not isinstance(model, str):
                return _block("cedarloom-guard blocked model: model must be a string")
            model_name = (model or "").strip()
            if model_name and model_name not in allowed_models:
                return _block(f"cedarloom-guard blocked model: {model_name!r} is not allowed")

        return None
    except BaseException as exc:
        return _block(f"cedarloom-guard pre_llm_call failed closed: {type(exc).__name__}")


def register(ctx: Any) -> None:
    """Register CedarLoom guard hooks with Hermes Agent."""
    ctx.register_hook("pre_tool_call", _on_pre_tool_call)
    ctx.register_hook("pre_llm_call", _on_pre_llm_call)
