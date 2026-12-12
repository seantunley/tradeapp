"""Resolve GitHub events without interpolating event-controlled strings into shell."""
import json
import os
from pathlib import Path
from common import Git, Invalid


def context(event, name):
    if name == "pull_request":
        pr = event["pull_request"]
        return pr["base"]["sha"], pr["head"]["sha"], pr["user"]["login"]
    if name == "merge_group":
        group = event["merge_group"]
        return group["base_sha"], group["head_sha"], ""
    if name == "push":
        return event["before"], event["after"], ""
    if name == "workflow_dispatch":
        return event["inputs"]["base"], event["inputs"]["head"], ""
    raise Invalid("unsupported GitHub event")


if __name__ == "__main__":
    base, head, author = context(json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text()), os.environ["GITHUB_EVENT_NAME"])
    git = Git(".")
    git.commit(base)
    git.commit(head)
    # Login is not emitted to shell/output; only verified hex commit IDs.
    with open(os.environ["GITHUB_OUTPUT"], "a") as handle:
        handle.write(f"base={base}\nhead={head}\n")
