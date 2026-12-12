"""Markdown structure, relevant-change heuristics and repository-local links."""
import posixpath
import re
from urllib.parse import unquote, urlsplit
from common import Invalid, SECTIONS, safe_path

FENCE = re.compile(r"^\s*(`{3,}|~{3,})(.*)$")


def blocks(text):
    result, active, lines, number = [], None, [], 0
    for line in text.splitlines():
        fence = FENCE.match(line)
        if active:
            if fence and fence[1][0] == active[0][0] and len(fence[1]) >= len(active[0]) and not fence[2].strip():
                if active[1] == "mermaid":
                    result.append({"block": number, "source": "\n".join(lines)})
                active, lines = None, []
            else:
                lines.append(line)
        elif fence:
            active = (fence[1], fence[2].strip())
            if active[1] == "mermaid":
                number += 1
    if active:
        raise Invalid("unclosed Markdown fence")
    return result


def headings(text):
    result, current = {}, None
    in_fence = False
    for line in text.splitlines():
        if FENCE.match(line):
            in_fence = not in_fence
        match = re.match(r"^## (.+?)\s*#*$", line) if not in_fence else None
        if match:
            current = re.sub(r"^\d+\.\s*", "", match[1]).lower()
            result[current] = []
        elif current:
            result[current].append(line)
    return {key: "\n".join(value).strip() for key, value in result.items()}


def substantive(text):
    sections = headings(text)
    content = "\n".join(v for k, v in sections.items() if not any(w in k for w in ("revision", "history", "evidence", "identity")))
    if not sections:
        content = text
    content = re.sub(r"\[[^\]]*\]\([^)]*\)", "", content)
    content = re.sub(r"https?://\S+", "", content)
    content = re.sub(r"\b\d{4}-\d{2}-\d{2}\b|\bv?\d+\.\d+(?:\.\d+)?\b", "", content)
    return re.sub(r"[\s*_`#|>-]+", "", content).lower()


def meaningful(before, after):
    return bool(substantive(after)) and substantive(before) != substantive(after)


def unsafe_diagram(source):
    return bool(re.search(r"%%\{|^---|\bclick\b|\bhref\b|https?://|<|>|@\{", source, re.M)
                and re.search(r"%%\{|^---|\bclick\b|\bhref\b|https?://|<\s*/?\s*[a-zA-Z]|@\{", source, re.M))


def check_document(text, sections=(), diagram_kinds=(), *, placeholders=True):
    errors = []
    content = headings(text)
    if not text.startswith("# "):
        errors.append("title")
    for section in sections:
        body = content.get(section.lower(), "")
        if not body:
            errors.append("section:" + section)
        elif re.fullmatch(r"(?:N/?A|not applicable|TODO|TBD)[.\s]*", body, re.I):
            errors.append("unsupported-section:" + section)
    if placeholders and re.search(r"\b(?:TODO|TBD|FILL_ME|REPLACE_ME)\b", text):
        errors.append("placeholder")
    if sections:
        if not re.search(r"source-verified|provider-observed|operator-confirmed|test-verified|proposed|unknown", text):
            errors.append("evidence-status")
        if not re.search(r"\b[a-f0-9]{40}\b", text):
            errors.append("source-sha")
        if not re.search(r"\]\((?:(?:\.\./)+(?:backend|mobile|scripts)/|https://github\.com/seantunley/tradeapp/blob/[a-f0-9]{40}/(?:backend|mobile|scripts)/)", text):
            errors.append("source-links")
    try:
        diagrams = blocks(text)
    except Invalid:
        return errors + ["unclosed-fence"]
    patterns = {"component": r"^(flowchart|graph)\b", "sequence": r"^sequenceDiagram\b",
                "state": r"^stateDiagram", "data": r"^erDiagram\b", "failure": r"^(flowchart|graph)\b"}
    for kind in diagram_kinds:
        if not any(re.search(patterns[kind], b["source"].strip()) for b in diagrams):
            errors.append("diagram-kind:" + kind)
    for block in diagrams:
        if unsafe_diagram(block["source"]):
            errors.append("unsafe-diagram:" + str(block["block"]))
    return sorted(set(errors))


def anchors(text):
    seen, result = {}, set()
    # GitHub duplicate headings suffix -1, -2, etc.; ignore fenced code headings.
    active = False
    for line in text.splitlines():
        if FENCE.match(line):
            active = not active
        match = re.match(r"^#{1,6}\s+(.+?)\s*#*$", line) if not active else None
        if match:
            slug = re.sub(r"[^\w\- ]", "", match[1].lower()).replace(" ", "-")
            count = seen.get(slug, 0)
            seen[slug] = count + 1
            result.add(slug + ("-" + str(count) if count else ""))
    result.update(re.findall(r'<a\s+(?:id|name)=["\']([^"\']+)', text))
    return result


def check_links(git, ref, path, text):
    errors = []
    # Inline and reference links outside code fences. Paths with spaces must use <...>.
    clean = re.sub(r"(?ms)^\s*```.*?^\s*```\s*$", "", text)
    links = []
    for start in re.finditer(r"\[[^\]]*\]\(", clean):
        offset = start.end()
        if offset < len(clean) and clean[offset] == "<":
            end = clean.find(">", offset)
            if end >= 0:
                links.append(clean[offset + 1:end])
            continue
        depth, target = 0, []
        while offset < len(clean):
            char = clean[offset]
            if char == "\\" and offset + 1 < len(clean):
                offset += 1
                target.append(clean[offset])
            elif char == "(" :
                depth += 1
                target.append(char)
            elif char == ")":
                if depth == 0:
                    break
                depth -= 1
                target.append(char)
            elif char.isspace() and depth == 0:
                break
            else:
                target.append(char)
            offset += 1
        links.append("".join(target))
    links += re.findall(r"(?m)^\s*\[[^\]]+\]:\s*(\S+)", clean)
    tree = git.tree(ref)
    for raw in links:
        link = urlsplit(raw.strip("<>"))
        if link.scheme or link.netloc:
            if link.scheme not in ("https", "http", "mailto"):
                errors.append("link-scheme:" + raw)
            continue
        target = unquote(link.path)
        target = posixpath.normpath(posixpath.join(posixpath.dirname(path), target)) if target else path
        try:
            safe_path(target)
        except Invalid:
            errors.append("link-traversal:" + raw)
            continue
        if target not in tree:
            if not link.fragment and any(p.startswith(target.rstrip("/") + "/") for p in tree):
                continue
            errors.append("link-missing:" + raw)
        elif link.fragment and target.endswith(".md"):
            if unquote(link.fragment) not in anchors(git.read(ref, target)):
                errors.append("link-anchor:" + raw)
        elif tree[target][0] == "120000":
            errors.append("link-symlink:" + raw)
    return sorted(set(errors))
