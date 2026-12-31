"""Assemble one development Railway Function. Read only source literals, never app settings."""
import ast
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
BACKEND = HERE.parents[1] / "backend"


def assignments(path):
    tree = ast.parse((BACKEND / path).read_text(encoding="utf8"))
    return {item.targets[0].id: item.value for item in tree.body
            if isinstance(item, ast.Assign) and isinstance(item.targets[0], ast.Name)}


def build():
    inspection = assignments("routes/inspection.py")
    languages = assignments("services/inspection_languages.py")
    # Keep the dealer voice, language behaviour and guidance, excluding form-specific
    # panel metadata, navigation context and any recording or database code.
    names = ", ".join(ast.literal_eval(k) for k in languages["LOCAL"].keys)
    speech = languages["SPEECH"]
    guided = inspection["GUIDED_INSTRUCTIONS"]
    parts = [ast.literal_eval(speech.left.left), "South African English, ", names, ast.literal_eval(speech.right),
             ast.literal_eval(guided.left.left.left), ast.literal_eval(inspection["INSPECTION_RULES"]),
             " This is a brief public practice with a fictional car. Focus on bodywork. "
             "Never collect identifying details. Keep each reply to one short sentence. "
             "Wait silently for the visitor to speak first. A greeting such as Hi is a complete first turn. "
             "When greeted, respond immediately in their language. In English say: Hi, I am Ava. "
             "What do you notice about the bodywork? Wait for their answer. Do not repeat the introduction. "
             "When the visitor finishes, thank them and say the demonstration is over."]
    values = {"liveModel": ast.literal_eval(inspection["LIVE_MODEL"]), "guided": "".join(parts),
              "page": source("index.html"), "styles": source("style.css"), "client": source("demo.js")}
    constants = [f"const {k} = {json.dumps(v)};" for k, v in values.items()]
    return "\n".join([*constants, source("guard.mjs"), source("voice.mjs"), source("service.mjs")])


def source(name):
    return (HERE / name).read_text(encoding="utf8")


if __name__ == "__main__":
    print(build())
