import json
import unittest
from copy import deepcopy

from jianying_bridge.editor_patch import apply_changes
from jianying_bridge.vision import BridgeError


class EditorPatchTests(unittest.TestCase):
    def setUp(self):
        caption = dict(id="txt", type="subtitle", recognize_task_id="reco",
                       words=dict(text=["hi"], start_time=[0], end_time=[1000]),
                       content=json.dumps(dict(text="hi", styles=[dict(size=5, range=[0, 2])])))
        child = dict(duration=1000000, materials=dict(texts=[caption]),
                     tracks=[dict(id="track", type="text", segments=[
                         dict(id="cue", target_timerange=dict(duration=1000000), material_id="txt")])])
        self.child = child
        self.caption = caption
        self.doc = dict(materials=dict(drafts=[dict(id="inner", type="combination", draft=child)]))

    def patch(self, *changes):
        apply_changes(self.doc, list(changes), lambda: "new-id", lambda _: None)

    def test_reorder_tracks_preserves_type_and_other_slots(self):
        self.child["tracks"].extend([dict(id="other", segments=[]), dict(id="video", segments=[])])
        def move(order):
            self.patch(dict(id="tracks", sequence="inner", fields=dict(trackOrder=order)))
        for invalid in ([], ["track", "track"], ["video", "absent"]):
            with self.assertRaises(BridgeError):
                move(invalid)
        move(["video", "track"])
        self.assertEqual([t["id"] for t in self.child["tracks"]], ["video", "other", "track"])
        self.assertEqual(self.child["tracks"][2]["segments"][0]["track_render_index"], 2)
        self.assertTrue(self.child["render_index_track_mode_on"])
        self.assertEqual(self.caption["type"], "subtitle")

    def test_recognized_text_preserves_identity(self):
        self.patch(dict(id="cue", sequence="inner", fields=dict(text="updated")))
        self.assertEqual(self.caption["recognize_task_id"], "reco")
        self.assertFalse(self.caption["words"])
        self.assertEqual(json.loads(self.caption["content"])["styles"][0]["range"], [0, 7])

    def test_keep_caption_and_title_lanes_distinct(self):
        self.child["tracks"][0]["flag"] = 1
        self.caption.update(add_type=1, group_id="Auto_test")
        self.child["materials"]["texts"].append(dict(
            id="label", type="text", content=self.caption["content"]))
        self.child["tracks"].append(dict(id="titles", type="text", flag=0, segments=[
            dict(id="title", target_timerange=dict(duration=1000000), material_id="label")]))
        for item, track in [("cue", "titles"), ("title", "track")]:
            with self.assertRaises(BridgeError):
                self.patch(dict(id=item, sequence="inner", fields=dict(track=track, start=1000000)))
        self.patch(dict(id="cue", sequence="inner", fields=dict(text="字幕")),
                   dict(id="title", sequence="inner", fields=dict(text="标题")))
        self.assertEqual(self.caption["group_id"], "Auto_test")
        self.assertEqual(self.caption["recognize_task_id"], "reco")
        self.assertEqual([m["type"] for m in self.child["materials"]["texts"]], ["subtitle", "text"])
        self.assertEqual([t["flag"] for t in self.child["tracks"]], [1, 0])

    def test_split_does_not_share_material(self):
        self.patch(dict(id="cue", sequence="inner", fields=dict(length=500000)),
                   dict(id="part", clone="cue", sequence="inner",
                        fields=dict(start=500000, length=500000, text="later")))
        self.assertEqual(len(self.child["tracks"][0]["segments"]), 2)
        self.assertEqual(json.loads(self.caption["content"])["text"], "hi")
        self.assertEqual(len(self.child["materials"]["texts"]), 2)

    def test_reject_raw_paths_and_overlap(self):
        before = deepcopy(self.doc)
        with self.assertRaises(BridgeError):
            self.patch(dict(id="cue", sequence="inner", fields=dict(path="/etc/example")))
        self.assertEqual(before, self.doc)
        with self.assertRaises(BridgeError):
            self.patch(dict(id="part", clone="cue", sequence="inner", fields={}))

    def test_gradient_and_solid_round_trip(self):
        def fill(run):
            self.patch(dict(id="cue", sequence="inner", fields=dict(runs=[run])))
            return json.loads(self.caption["content"])["styles"][0]["fill"]["content"]
        gradient = dict(mode="all", angle=90, alpha=[1, .4], percent=[.2, 1],
                        color=[[1, 1, 1], [.5, 0, 0]])
        self.assertEqual(fill(dict(gradient=gradient))["gradient"], gradient)
        gradient.update(mode="single", angle=-45)
        self.assertEqual(fill(dict(gradient=gradient))["gradient"], gradient)
        for invalid in (dict(mode="unknown"), dict(percent=[.9, .2]), dict(alpha=[-1, 2]),
                        dict(color=[[1, 0], [0, 0, 0]]), dict(alpha=[1]), dict(path="file")):
            with self.assertRaises(BridgeError):
                fill(dict(gradient={**gradient, **invalid}))
        self.assertEqual(fill(dict(gradient=None, color=[0, .5, 1])),
                         dict(render_type="solid", solid=dict(color=[0, .5, 1])))
