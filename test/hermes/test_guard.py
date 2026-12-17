"""Unit tests for the CedarLoom Hermes guard plugin (hermes/guard/__init__.py)."""

from __future__ import annotations

import importlib.util
import json
import os
import tempfile
import unittest.mock
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
GUARD_PATH = REPO_ROOT / "hermes" / "guard" / "__init__.py"


def _load_guard_module() -> Any:
    spec = importlib.util.spec_from_file_location("cedarloom_guard_test", GUARD_PATH)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Failed to load spec for {GUARD_PATH}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


guard = _load_guard_module()


class _FakeContext:
    def __init__(self) -> None:
        self.hooks: dict[str, Any] = {}

    def register_hook(self, name: str, callback: Any) -> None:
        self.hooks[name] = callback


class GuardTestBase(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name).resolve()
        self.vault = self.root / "vault"
        self.hermes_home = self.root / "hermes"
        self.cvault_home = self.root / "cvault"

        (self.vault / "inbox").mkdir(parents=True)
        (self.vault / "archive").mkdir(parents=True)
        (self.vault / "topics").mkdir(parents=True)
        (self.vault / ".git" / "hooks").mkdir(parents=True)
        (self.vault / "rules.md").write_text("# Private\nSkip: secret-project\n", encoding="utf-8")

        (self.hermes_home / "plugins" / "cedarloom-guard").mkdir(parents=True)
        (self.hermes_home / "scripts").mkdir(parents=True)
        (self.hermes_home / ".env").write_text("CVAULT_HOME=x\n", encoding="utf-8")
        (self.hermes_home / "config.yaml").write_text("model: test\n", encoding="utf-8")

        self.cvault_home.mkdir(parents=True)
        self._write_config("personal")

        self._orig_env = os.environ.copy()
        self._orig_cwd = os.getcwd()
        os.environ["CVAULT_HOME"] = str(self.cvault_home)
        os.environ["HERMES_HOME"] = str(self.hermes_home)
        os.environ.pop("CVAULT_ALLOWED_MODELS", None)
        os.chdir(self.vault)
        guard._RULES_CACHE.clear()

    def tearDown(self) -> None:
        os.chdir(self._orig_cwd)
        os.environ.clear()
        os.environ.update(self._orig_env)
        guard._RULES_CACHE.clear()
        self._tmp.cleanup()

    def _write_config(self, mode: str) -> None:
        (self.cvault_home / "config.json").write_text(
            json.dumps({"vault": str(self.vault), "mode": mode}),
            encoding="utf-8",
        )

    def assertBlocked(self, result: Any, msg: str = "") -> dict[str, str]:
        self.assertIsInstance(result, dict, f"Expected block dict, got {result!r} ({msg})")
        self.assertEqual(result.get("action"), "block", f"Expected action=block ({msg})")
        message = result.get("message")
        self.assertIsInstance(message, str, f"Block message must be str ({msg})")
        self.assertTrue(message.strip(), f"Block message must be non-empty ({msg})")
        return result


class TestRegistration(GuardTestBase):
    def test_register_registers_both_hooks(self) -> None:
        ctx = _FakeContext()
        guard.register(ctx)
        self.assertEqual(set(ctx.hooks.keys()), {"pre_tool_call", "pre_llm_call"})
        self.assertIs(ctx.hooks["pre_tool_call"], guard._on_pre_tool_call)
        self.assertIs(ctx.hooks["pre_llm_call"], guard._on_pre_llm_call)

    def test_rules_cache_by_mtime(self) -> None:
        terms1 = guard._load_skip_terms(str(self.vault))
        self.assertEqual(terms1, ("secret-project",))
        with unittest.mock.patch("builtins.open", side_effect=AssertionError("should use cache")):
            terms2 = guard._load_skip_terms(str(self.vault))
        self.assertEqual(terms2, ("secret-project",))


class TestPreToolCall(GuardTestBase):
    def test_allows_read_and_search(self) -> None:
        self.assertIsNone(guard._on_pre_tool_call("read_file", {"path": str(self.vault / "rules.md")}))
        self.assertIsNone(guard._on_pre_tool_call("search_files", {"path": str(self.vault / "topics")}))

    def test_blocks_reading_hermes_env_and_symlink(self) -> None:
        self.assertBlocked(guard._on_pre_tool_call("read_file", {"path": str(self.hermes_home / ".env")}))
        self.assertBlocked(guard._on_pre_tool_call("search_files", {"path": str(self.hermes_home / ".env")}))
        link = self.vault / "inbox" / "env-link.md"
        link.symlink_to(self.hermes_home / ".env")
        self.assertBlocked(guard._on_pre_tool_call("read_file", {"path": str(link)}))

    def test_blocks_disallowed_tools(self) -> None:
        for tool in (
            "skill_manage",
            "execute_code",
            "send_message",
            "web_search",
            "web_extract",
            "delegate_task",
            "browser_open",
            "connectors__slack",
            "",
        ):
            self.assertBlocked(guard._on_pre_tool_call(tool, {}), f"tool={tool}")

    def test_write_and_patch_allow_inbox_and_archive_only(self) -> None:
        for tool in ("write_file", "patch"):
            self.assertIsNone(guard._on_pre_tool_call(tool, {"path": str(self.vault / "inbox" / "note.md")}))
            self.assertIsNone(guard._on_pre_tool_call(tool, {"path": str(self.vault / "archive" / "note.md")}))
            self.assertIsNone(guard._on_pre_tool_call(tool, {"path": "inbox/sub/note.md"}))

            self.assertBlocked(guard._on_pre_tool_call(tool, {"path": str(self.vault / "topics" / "note.md")}))
            self.assertBlocked(guard._on_pre_tool_call(tool, {"path": str(self.vault / "rules.md")}))
            self.assertBlocked(guard._on_pre_tool_call(tool, {"path": str(self.vault / "inbox" / ".." / "topics" / "x.md")}))
            self.assertBlocked(guard._on_pre_tool_call(tool, {"path": str(self.vault / "inbox")}))
            self.assertBlocked(guard._on_pre_tool_call(tool, {}))

    def test_write_blocks_symlink_escape(self) -> None:
        escape_link = self.vault / "inbox" / "escape.md"
        escape_link.symlink_to(self.vault / "topics" / "target.md")
        self.assertBlocked(guard._on_pre_tool_call("write_file", {"path": str(escape_link)}))

        dir_link = self.vault / "archive" / "dirlink"
        dir_link.symlink_to(self.vault / "topics")
        self.assertBlocked(guard._on_pre_tool_call("patch", {"path": str(dir_link / "target.md")}))

    def test_blocks_protected_paths(self) -> None:
        skills_dir = self.root / "skills" / "brain-daily"
        skills_dir.mkdir(parents=True)
        for target in (
            self.hermes_home / "plugins" / "cedarloom-guard" / "__init__.py",
            self.hermes_home / "config.yaml",
            self.hermes_home / "scripts" / "vault-check.sh",
            self.hermes_home / ".env",
            skills_dir / "SKILL.md",
            self.vault / "inbox" / "skills" / "evil.md",
            self.vault / ".git" / "hooks" / "pre-commit",
        ):
            self.assertBlocked(guard._on_pre_tool_call("write_file", {"path": str(target)}), str(target))

    def test_terminal_allows_expected_commands(self) -> None:
        inbox_file = self.vault / "inbox" / "a.md"
        inbox_file.write_text("hi\n", encoding="utf-8")
        allowed = [
            "cvault note add topics/a.md --from inbox/a.md",
            "git status",
            "git diff",
            "git log -n 5",
            "git push origin main",
            "git switch -c review/daily",
            "git ls-files",
            "git grep -n 'hello'",
            "rg 'hello' topics/",
            "ls inbox/",
            "cat inbox/a.md",
            "cmp -s inbox/a.md topics/a.md && rm inbox/a.md",
            'cmp -s -- "inbox/a.md" "sources/2026-12-17-a.md" && git ls-files --error-unmatch -- "sources/2026-12-17-a.md" && rm -- "inbox/a.md"',
            "mkdir -p archive/2026-12-17",
            "mkdir --parents inbox/sub",
            "mv inbox/a.md archive/",
            "mv -n inbox/a.md archive/2026-12-17/a.md",
            "mv inbox/a.md archive/a.md",
            "rm inbox/a.md",
            "git fetch && git status",
        ]
        for cmd in allowed:
            self.assertIsNone(guard._on_pre_tool_call("terminal", {"command": cmd}), f"cmd={cmd}")

    def test_terminal_gh_pr_team_only(self) -> None:
        self.assertBlocked(guard._on_pre_tool_call("terminal", {"command": "gh pr list"}))
        self._write_config("team")
        self.assertIsNone(guard._on_pre_tool_call("terminal", {"command": "gh pr create --fill"}))
        self.assertBlocked(guard._on_pre_tool_call("terminal", {"command": "gh repo delete"}))
        self.assertBlocked(guard._on_pre_tool_call("terminal", {"command": "gh api /user"}))

    def test_terminal_blocks_disallowed_commands_and_operators(self) -> None:
        blocked = [
            "",
            "   ",
            "git commit -m 'x'",
            "git -c core.hooksPath=/dev/null status",
            "git -ccore.hooksPath=/dev/null push",
            "git push --no-verify",
            "git config user.name evil",
            "git remote add origin https://example.com/r.git",
            "git add .",
            "git reset --hard",
            "curl https://example.com",
            "wget https://example.com",
            "bash -c 'id'",
            "sh -c 'id'",
            "node -e '1'",
            "python -c '1'",
            "python3 -c '1'",
            "env",
            "printenv",
            "./git status",
            "/tmp/git status",
            "git status > out.txt",
            "cat inbox/a.md | rg foo",
            "git status; ls",
            "git status || ls",
            "git status &",
            "git status && curl https://example.com",
            "git status && ",
            "rg $(whoami)",
            "rg `whoami`",
            "rg 'unclosed",
            "git status\nls",
            "rm -rf inbox/",
            "rm -f inbox/a.md",
            "rm -r inbox/a.md",
            "rm inbox/a.md inbox/b.md",
            "rm topics/a.md",
            "mv inbox/a.md topics/a.md",
            "mv topics/a.md archive/a.md",
            "mv inbox archive",
            "mkdir",
            "mkdir -p topics/sub",
            "mkdir -p archive/../topics/sub",
            "mkdir -p /tmp/outside",
            "mkdir -m 777 archive/sub",
            "mkdir -p archive/skills",
            "git grep --no-index foo",
            "git grep -O sh foo",
            "git grep -Osh foo",
            "git grep --open-files-in-pager=sh foo",
            "git grep --textconv foo",
            "cat .env",
            f"cat {self.hermes_home}/.env",
            "cat .git/config",
            "find . -exec id \\;",
            "rg --pre=cat foo",
            f"ls {self.hermes_home}/plugins/",
            f"cat {self.hermes_home}/config.yaml",
            "ls .git/hooks",
        ]
        for cmd in blocked:
            self.assertBlocked(guard._on_pre_tool_call("terminal", {"command": cmd}), f"cmd={cmd!r}")

    def test_terminal_blocks_non_string_command(self) -> None:
        self.assertBlocked(guard._on_pre_tool_call("terminal", {"command": ["git", "status"]}))
        self.assertBlocked(guard._on_pre_tool_call("terminal", {"command": None}))
        self.assertBlocked(guard._on_pre_tool_call("terminal", "git status"))

    def test_mkdir_blocks_symlink_escape(self) -> None:
        dir_link = self.vault / "archive" / "dirlink"
        dir_link.symlink_to(self.vault / "topics")
        self.assertBlocked(guard._on_pre_tool_call("terminal", {"command": "mkdir -p archive/dirlink/sub"}))

    def test_missing_or_corrupt_config_fails_closed(self) -> None:
        (self.cvault_home / "config.json").unlink()
        self.assertBlocked(guard._on_pre_tool_call("write_file", {"path": str(self.vault / "inbox" / "a.md")}))
        self.assertBlocked(guard._on_pre_tool_call("patch", {"path": str(self.vault / "inbox" / "a.md")}))
        self.assertBlocked(guard._on_pre_tool_call("terminal", {"command": "git status"}))

        (self.cvault_home / "config.json").write_text("{not json", encoding="utf-8")
        self.assertBlocked(guard._on_pre_tool_call("write_file", {"path": str(self.vault / "inbox" / "a.md")}))
        self.assertBlocked(guard._on_pre_tool_call("terminal", {"command": "git status"}))

        (self.cvault_home / "config.json").write_text(json.dumps({"vault": str(self.vault), "mode": "invalid"}), encoding="utf-8")
        self.assertBlocked(guard._on_pre_tool_call("terminal", {"command": "git status"}))

    def test_exception_inside_helper_fails_closed(self) -> None:
        with unittest.mock.patch.object(guard, "_check_terminal_tool", side_effect=RuntimeError("boom")):
            res = self.assertBlocked(guard._on_pre_tool_call("terminal", {"command": "git status"}))
            self.assertIn("failed closed", res["message"])
            self.assertNotIn("boom", res["message"])


class TestPreLlmCall(GuardTestBase):
    def test_allows_permitted_platforms(self) -> None:
        for plat in ("", "cli", "cron", "local"):
            self.assertIsNone(guard._on_pre_llm_call(user_message="Summarize inbox.", platform=plat))

    def test_blocks_messaging_platforms(self) -> None:
        for plat in ("telegram", "slack", "discord", "whatsapp", "signal"):
            self.assertBlocked(guard._on_pre_llm_call(user_message="hello", platform=plat), plat)

    def test_blocks_secrets_without_echoing_value(self) -> None:
        secret_samples = [
            "AKIAIOSFODNN7EXAMPLE",
            "ghp_1234567890abcdef1234567890abcdef1234",
            "npm_1234567890abcdef1234567890abcdef1234",
            "pypi-AgEIcHlwaS5vcmcCJDk1MjQ1Njc4OTAxMjM0NTY3ODkw",
            "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
            "Bearer abcdefghijklmnopqrstuvwxyz012345",
            "api_key = supersecretliteralvalue123456",
            "https://user:s3cr3tp4ss@example.com/db",
            "sk-ant-api03-1234567890abcdef1234567890",
            "sk-proj-1234567890abcdef1234567890",
            "-----BEGIN PRIVATE KEY-----",
        ]
        for secret in secret_samples:
            res = self.assertBlocked(
                guard._on_pre_llm_call(user_message=f"Use this: {secret}", platform="cli"),
                secret[:12],
            )
            self.assertNotIn(secret, res["message"])

    def test_allows_placeholder_secrets(self) -> None:
        safe_prompts = [
            "Set api_key = $MY_API_KEY_VALUE_12345",
            "Set api_key = ${MY_API_KEY}",
            "Set token = <your-token-here>",
            "Set secret = ****************",
            "https://user:${DB_PASS}@example.com/db",
            "https://user:****@example.com/db",
        ]
        for prompt in safe_prompts:
            self.assertIsNone(guard._on_pre_llm_call(user_message=prompt, platform="cli"), prompt)

    def test_enforces_allowed_models(self) -> None:
        os.environ["CVAULT_ALLOWED_MODELS"] = "claude-sonnet-4, gpt-5 "
        self.assertIsNone(guard._on_pre_llm_call(user_message="hi", model="claude-sonnet-4", platform="cli"))
        self.assertIsNone(guard._on_pre_llm_call(user_message="hi", model="gpt-5", platform="cli"))
        self.assertIsNone(guard._on_pre_llm_call(user_message="hi", model="", platform="cli"))
        self.assertBlocked(guard._on_pre_llm_call(user_message="hi", model="other-model", platform="cli"))

    def test_exception_fails_closed(self) -> None:
        with unittest.mock.patch.object(guard, "_SECRET_PATTERNS", None):
            res = self.assertBlocked(guard._on_pre_llm_call(user_message="hi", platform="cli"))
            self.assertIn("failed closed", res["message"])


if __name__ == "__main__":
    unittest.main()
