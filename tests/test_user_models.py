"""Your own models: Customizer parsing, the models folder and the page messages."""
from __future__ import annotations

from pathlib import Path

import pytest  # pyright: ignore[reportMissingImports]
from test_plugin import results, stl

import orcad


class _Scad:
    """orcad.scad, looked up on every use: other tests reload the plugin module."""

    def __getattr__(self, name):
        return getattr(orcad.scad, name)


scad = _Scad()

CUSTOMIZER = """// Parametric knob
// for 6 mm shafts

/* [Size] */
// Outer diameter
diameter = 30;        // [10:1:80]
height = 12.5;        // [5:40]
style = "round";      // [round, star, hex]
grip = 2;             // [1:Light, 2:Medium, 3:Heavy]
label = "";           // 10
flat = true;
chamfer = 0.6;
points = [1, 2, 3];
/* [Hidden] */
$fn = 64;
eps = 0.01;

module knob() { cylinder(d = diameter, h = height); }
late = 3;
knob();
"""


def test_customizer_annotations_become_catalog_parameters():
    parsed = scad.parse_customizer(CUSTOMIZER)
    params = {p["variable"]: p for p in parsed["parameters"]}
    assert list(params) == ["diameter", "height", "style", "grip", "label", "flat", "chamfer", "points"]
    assert parsed["description"] == "Parametric knob for 6 mm shafts"
    assert params["diameter"] == {"variable": "diameter", "label": "Diameter", "type": "integer", "default": 30,
                                  "group": "Size", "help": "Outer diameter", "min": 10, "max": 80, "step": 1}
    assert params["height"]["type"] == "number" and params["height"]["step"] == 0.1
    assert [o["value"] for o in params["style"]["options"]] == ["round", "star", "hex"]
    assert params["grip"]["type"] == "integer" and params["grip"]["options"][1] == {"value": 2, "label": "Medium"}
    assert params["label"]["max_length"] == 10 and params["label"]["allow_empty"] is True
    assert params["flat"]["type"] == "boolean"
    assert "min" not in params["chamfer"], "a number without a range stays free"
    assert params["points"]["type"] == "vector" and params["points"]["default"] == [1, 2, 3]
    assert "eps" not in params and "late" not in params


def test_customizer_defaults_always_pass_their_own_validation(tmp_path):
    text = "a = 7.25; // [0:0.5:10]\nb = 3; // [10:20]\nc = 4; // [1, 2, 3]\n"
    params = {p["variable"]: p for p in scad.parse_customizer(text)["parameters"]}
    assert params["a"]["step"] == 0.01, "the step widens to reach a default that is off the grid"
    assert params["b"]["min"] == 3, "the range widens to include the default"
    assert params["c"]["options"][0]["value"] == 4


class _Runner:
    """Renders nothing, but validates like the real runner against the live backend."""

    def __init__(self, tmp_path):
        self.engine = orcad.scad.EngineInfo("openscad", "2026.09.22", True)
        self.path = tmp_path / "model.stl"
        self.path.write_bytes(stl())

    def render_object(self, name, params, quality, cancel=None):
        orcad.scad.validate_parameters(name, params)
        return orcad.scad.RenderResult(self.path, False, 12, [], 12)


@pytest.fixture
def session(tmp_path, monkeypatch, models):
    monkeypatch.setattr(orcad, "EXPORTS_DIR", tmp_path / "exports")
    posted = []
    s = orcad.Session(posted.append)
    s._runner = _Runner(tmp_path)
    s.posted = posted  # type: ignore[attr-defined]  # what results() reads
    return s


@pytest.fixture
def models(tmp_path, monkeypatch):
    root = tmp_path / "models"
    root.mkdir()
    monkeypatch.setattr(orcad, "user_models_dir", lambda: root)
    yield root
    scad.set_user_objects({})


def test_the_folder_scan_finds_files_and_model_subfolders(models):
    (models / "knob.scad").write_text(CUSTOMIZER, encoding="utf-8")
    (models / "Big Box.scad").write_text("w = 10; // [1:100]\ncube(w);\n", encoding="utf-8")
    (models / "clip").mkdir()
    (models / "clip" / "clip.scad").write_text("include <parts.scad>\n", encoding="utf-8")
    (models / "clip" / "parts.scad").write_text("module part() {}\n", encoding="utf-8")
    (models / "notes.txt").write_text("not a model", encoding="utf-8")
    index = orcad.scan_user_models()
    assert sorted(index) == ["my:big-box", "my:clip", "my:knob"]
    assert index["my:knob"]["category"] == "My models" and index["my:knob"]["user"] is True
    assert index["my:big-box"]["label"] == "Big Box"
    assert scad.source_path("my:clip") == models / "clip" / "clip.scad"
    assert scad.defaults("my:knob")["diameter"] == 30
    assert scad.validate_parameters("my:knob", {"diameter": 40, "label": ""})["diameter"] == 40
    with pytest.raises(scad.ValidationError):
        scad.validate_parameters("my:knob", {"diameter": 500})


def test_a_user_model_renders_through_the_catalog_path(models, tmp_path):
    (models / "knob.scad").write_text(CUSTOMIZER, encoding="utf-8")
    orcad.scan_user_models()
    program = scad.program(scad.source_path("my:knob"), scad.validate_parameters("my:knob", {"diameter": 44}),
                           "draft")
    assert program.startswith(f"include <{(models / 'knob.scad').as_posix()}>")
    assert "diameter=44;" in program


def test_an_edited_file_gets_a_new_cache_key(models):
    path = models / "knob.scad"
    path.write_text(CUSTOMIZER, encoding="utf-8")
    first = scad.user_models.source_hash(path)
    path.write_text(CUSTOMIZER + "\n// changed\n", encoding="utf-8")
    assert scad.user_models.source_hash(path) != first


def test_session_lists_the_folder_and_serves_its_models(session, models):
    listed = session.handle({"type": "user_models", "id": "u"})
    assert listed["type"] == "user_models" and listed["objects"] == {} and listed["dir"] == str(models)
    (models / "knob.scad").write_text(CUSTOMIZER, encoding="utf-8")
    listed = session.handle({"type": "user_models", "id": "u"})
    assert list(listed["objects"]) == ["my:knob"] and listed["objects"]["my:knob"]["user"] is True
    spec = session.handle({"type": "spec", "id": "s", "key": "my:knob"})
    assert spec["ok"] is True and spec["spec"]["user"] is True and spec["spec"]["parameters"][0]["variable"] == "diameter"
    assert session.handle({"type": "render", "id": 7, "purpose": "preview", "object": "my:knob",
                           "params": {"diameter": 20}}) is None
    assert results(session, 1)[0]["ok"] is True
    assert session.handle({"type": "thumbs", "id": 1, "keys": ["my:knob"]})["items"] == [], "no prebuilt preview"


def test_a_model_dropped_in_after_the_scan_still_renders(session, models):
    session.handle({"type": "user_models"})
    (models / "late.scad").write_text("size = 5; // [1:10]\ncube(size);\n", encoding="utf-8")
    assert session.handle({"type": "render", "id": 8, "purpose": "preview", "object": "my:late",
                           "params": {}}) is None
    assert results(session, 1)[0]["ok"] is True


def test_the_catalog_index_carries_preset_names_for_search():
    index = scad.index_payload()["objects"]
    assert "M3" in index["metric_nut"]["keywords"]
    assert all(not name.startswith("my:") for name in index)


def test_unknown_folder_contents_never_break_the_scan(models):
    (models / "huge.scad").write_bytes(b"x" * (scad.user_models.MAX_FILE_BYTES + 1))
    (models / "binary.scad").write_bytes(bytes(range(256)) * 4)
    (models / ".hidden.scad").write_text("a = 1;", encoding="utf-8")
    index = orcad.scan_user_models()
    assert list(index) == ["my:binary"]


def test_missing_folder_is_an_empty_library(tmp_path, monkeypatch):
    monkeypatch.setattr(orcad, "user_models_dir", lambda: tmp_path / "absent")
    assert orcad.scan_user_models() == {}
    assert not Path(tmp_path / "absent").exists(), "scanning never creates the folder"


def test_code_mode_opens_a_model_with_its_current_values(session, models):
    reply = session.handle({"type": "model_source", "id": 9, "key": "box", "params": {"length": 33}})
    assert reply["ok"] is True and reply["label"] == "Box"
    assert "length = 33;" in reply["code"] and "width = 20;" in reply["code"]
    (models / "knob.scad").write_text(CUSTOMIZER, encoding="utf-8")
    mine = session.handle({"type": "model_source", "id": 10, "key": "my:knob", "params": {"style": "hex"}})
    assert mine["ok"] is True and 'style = "hex";' in mine["code"] and "module knob()" in mine["code"]
    bad = session.handle({"type": "model_source", "id": 11, "key": "box", "params": {"length": -5}})
    assert bad["ok"] is False and bad["error"]
    assert session.handle({"type": "model_source", "id": 12, "key": "nope"})["ok"] is False


def test_every_catalog_model_opens_as_code():
    for key in scad.CATALOG["objects"]:
        text = scad.editable_source(key, {})
        assert text.strip(), key


def test_number_vectors_become_parameters():
    text = "size = [40, 30, 12]; // [5:200]\noffset = [0.5, -1];\nlong = [1, 2, 3, 4, 5];\nnested = [1, [2]];\n"
    params = {p["variable"]: p for p in scad.parse_customizer(text)["parameters"]}
    assert list(params) == ["size", "offset"], "longer or nested vectors stay in the file"
    assert params["size"] == {"variable": "size", "label": "Size", "type": "vector", "default": [40, 30, 12],
                              "group": "Parameters", "min": 5, "max": 200, "step": 1, "element": "integer"}
    assert params["offset"]["element"] == "number" and "min" not in params["offset"]


def test_vector_values_are_validated_and_written_as_openscad(models):
    (models / "tray.scad").write_text("size = [40, 30, 12]; // [5:200]\ncube(size);\n", encoding="utf-8")
    orcad.scan_user_models()
    assert scad.validate_parameters("my:tray", {"size": [50, 30, 10]})["size"] == [50, 30, 10]
    for bad in ([50, 30], [50, 30, 1], [50, 30, 10.5], "50,30,10", [True, 1, 2]):
        with pytest.raises(scad.ValidationError):
            scad.validate_parameters("my:tray", {"size": bad})
    program = scad.program(scad.source_path("my:tray"), scad.validate_parameters("my:tray", {"size": [50, 30, 10]}), "draft")
    assert "size=[50, 30, 10];" in program
    assert "size = [50, 30, 10];" in scad.editable_source("my:tray", {"size": [50, 30, 10]})
