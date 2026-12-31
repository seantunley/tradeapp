"""Create the AWS voice zip from the dealer guide and the exact mobile lockfile dependency."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
from runpy import run_path
import hashlib
import json
import sys

root = Path(__file__).resolve().parents[3]
demo = root / "infrastructure/ava-demo"
voice = root / "infrastructure/website-aws/voice"
ws = Path(sys.argv[1]).resolve()
package = json.loads((ws / "package.json").read_text())
if package.get("name") != "ws" or package.get("version") != "8.23.4":
    raise ValueError("Expected ws 8.23.4 from the mobile lockfile")
guide = run_path(str(demo / "bundle.py"))["build"]().splitlines()
exports = [f"export {line}" for line in guide if line.startswith(("const liveModel =", "const guided ="))]
assert len(exports) == 2
out = root / ".data/ava-package"
out.mkdir(parents=True, exist_ok=True)
target = out / "voice.zip"
with ZipFile(target, "w", compression=ZIP_DEFLATED) as z:
    z.writestr("website-aws/voice/guide.mjs", "\n".join(exports))
    for file in [demo/"voice.mjs",demo/"guard.mjs",voice/"handler.mjs",voice/"credential.mjs",voice/"admission.mjs"]:
        z.write(file, file.relative_to(root/"infrastructure").as_posix())
    for file in [ws/"package.json",ws/"LICENSE",*ws.glob("*.js"),*ws.glob("*.mjs"),*(ws/"lib").glob("*.js")]:
        z.write(file, "node_modules/ws/"+file.relative_to(ws).as_posix())
result = out / ("voice-" + hashlib.sha256(target.read_bytes()).hexdigest()[:16] + ".zip")
target.replace(result)
print(result.name)
