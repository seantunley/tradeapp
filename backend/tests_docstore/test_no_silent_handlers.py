"""Nothing fails silently (#289): a catch-all handler re-raises, logs, or says why hiding is right. No database."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "scripts"))
import check_silent_handlers as check  # noqa: E402


def test_no_catch_all_handler_is_silent():
    failing = [f"{path}:{line} ({state})" for path, line, state in check.handlers() if state in check.FAILS]
    assert failing == [], "re-raise or log on every path, or add '# silent-ok: <reason>' on the except line: " + ", ".join(failing)


def _states(tmp_path, *bodies):
    """The state of one handler per body: each is the indented body of an `except Exception` block."""
    (tmp_path / "m.py").write_text("import logging\nlog = logging.getLogger()\n" + "".join(
        f"def f{i}(x=0):\n    try:\n        pass\n    except Exception as e:{body}\n" for i, body in enumerate(bodies)))
    return [state for _, _, state in check.handlers(tmp_path)]


def test_the_check_tells_the_three_apart(tmp_path):
    (tmp_path / "m.py").write_text(
        "import logging\n"
        "def a():\n    try: pass\n    except Exception:\n        raise\n"
        "def b():\n    try: pass\n    except Exception:\n        logging.warning('x')\n"
        "def c():\n    try: pass\n    except Exception:  # silent-ok: display fallback only\n        return 1\n"
        "def d():\n    try: pass\n    except Exception:\n        return 1\n"
        "def e():\n    try: pass\n    except ValueError:\n        return 1\n")
    assert [state for _, _, state in check.handlers(tmp_path)] == ["raises", "logs", "excused", "silent"]


def test_a_raise_or_log_counts_only_if_every_path_passes_it(tmp_path):
    assert _states(
        tmp_path,
        "\n        return 1\n        raise",                                   # after a return: never reached
        "\n        def later():\n            log.error('x')\n        return later",  # in a function defined here
        "\n        handler = lambda: log.error('x')",                        # in a lambda
        "\n        if x:\n            log.warning('x')",                      # one branch only
        "\n        if x:\n            log.warning('x')\n        else:\n            raise",  # both branches
        "\n        for item in []:\n            log.warning('x')",            # a loop may run zero times
        "\n        if x:\n            return None\n        log.warning('x')",  # an early way out before the log
        "\n        if False:\n            raise",                             # a branch that can't run
        "\n        with open('f'):\n            log.error('x')",
        "\n        try:\n            x = 1\n        finally:\n            log.error('x')",
        "\n        return log.error('x')",
    ) == ["silent", "silent", "silent", "partly", "logs", "partly", "partly", "silent", "logs", "logs", "logs"]


def test_a_silent_ok_comment_needs_a_real_reason(tmp_path):
    assert _states(
        tmp_path,
        "  # silent-ok:\n        pass",
        "  # silent-ok: todo\n        pass",
        "  # silent-ok: ok fine\n        pass",
        "  # silent-ok: n/a\n        pass",
        "  # silent-ok: the caller shows a fallback label\n        pass",
        "\n        # silent-ok: counted in health() and retried later\n        pass",
    ) == ["no-reason", "no-reason", "no-reason", "no-reason", "excused", "excused"]
    assert set(check.FAILS) == {"silent", "partly", "no-reason"}


def test_a_file_that_cannot_be_parsed_stops_the_check(tmp_path):
    import pytest
    (tmp_path / "broken.py").write_text("def f(:\n")
    with pytest.raises(SystemExit) as stopped:
        list(check.handlers(tmp_path))
    assert "broken.py" in str(stopped.value)
