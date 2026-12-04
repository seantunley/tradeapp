"""Nothing fails silently (#289): a catch-all handler re-raises, logs, or says why hiding is right. No database."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "scripts"))
import check_silent_handlers as check  # noqa: E402


def test_no_catch_all_handler_is_silent():
    silent = [f"{path}:{line}" for path, line, state in check.handlers() if state == "silent"]
    assert silent == [], "re-raise, log, or add '# silent-ok: <reason>' on the except line: " + ", ".join(silent)


def test_the_check_tells_the_three_apart(tmp_path):
    (tmp_path / "m.py").write_text(
        "import logging\n"
        "def a():\n    try: pass\n    except Exception:\n        raise\n"
        "def b():\n    try: pass\n    except Exception:\n        logging.warning('x')\n"
        "def c():\n    try: pass\n    except Exception:  # silent-ok: display fallback\n        return 1\n"
        "def d():\n    try: pass\n    except Exception:\n        return 1\n"
        "def e():\n    try: pass\n    except ValueError:\n        return 1\n")
    assert [state for _, _, state in check.handlers(tmp_path)] == ["raises", "logs", "excused", "silent"]
