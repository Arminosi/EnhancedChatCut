import unittest

from jianying_bridge.editor_manifest import project_view


class EditorManifestTests(unittest.TestCase):
    def test_nested_audio_and_parent_references(self):
        target = dict(start=100000, duration=200000)
        audio = dict(
            name="Child", duration=300000,
            materials={"audios": [dict(id="wave", type="text_to_audio", path="in.wav")]},
            tracks=[dict(id="audio", type="audio", segments=[
                dict(id="sound", material_id="wave", speed=1.1, volume=3.2,
                     source_timerange=dict(start=300000, duration=220000),
                     target_timerange=target)
            ])],
        )
        parent = dict(
            name="Parent", fps=30, duration=300000, canvas_config=dict(width=640, height=360),
            materials={"videos": [dict(id="clip", type="video", path="unused.mp4")],
                       "drafts": [dict(id="inner", type="combination", draft=audio)]},
            tracks=[dict(id="visual", type="video", attribute=1, segments=[
                dict(id="v", material_id="clip", visible=False,
                     extra_material_refs=["inner"], target_timerange=target)
            ])],
        )
        view = project_view(parent)
        video = view["main"]["segments"][0]
        self.assertTrue(view["main"]["tracks"][0]["muted"])
        self.assertFalse(video["visible"])
        self.assertNotIn("media_path", video)
        child = view["children"][video["child"]]
        self.assertEqual(child["fps"], 30)
        sound = child["segments"][0]
        self.assertEqual(sound["volume"], 3.2)
        self.assertEqual(sound["speed"], 1.1)
        self.assertEqual(sound["source_range"]["start"], 300000)
        self.assertEqual(sound["media_path"], "in.wav")

    def test_disabled_adjustments_stay_disabled(self):
        from jianying_bridge.editor_manifest import _segment
        segment = dict(id="clip", material_id="source", target_timerange=dict(duration=1000000))
        refs = [dict(type="color_curves", luma=[dict(anchor=dict(x=0, y=.1))]),
                dict(type="primary_color_wheels", lift=dict(luma=.3)),
                dict(type="hsl", hue=.1, hsl_color_type=1)]
        enabled = _segment(segment, dict(type="video"), refs)
        self.assertEqual(set(enabled["grade"]), {"curves", "wheels", "hsl"})
        segment.update(enable_color_curves=False, enable_color_wheels=False, enable_hsl=False)
        self.assertNotIn("grade", _segment(segment, dict(type="video"), refs))
