#!/usr/bin/env python3
"""Host-only checks for the API 35 chooser QA gates and failure evidence."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from xml.etree import ElementTree as ET


spec = importlib.util.spec_from_file_location("reading_qa", Path(__file__).with_name("reading-qa.py"))
reading = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reading)
SYSTEM = "com.google.android.intentresolver"
LAUNCHER = f"{SYSTEM}/com.android.intentresolver.ChooserActivityLauncher"
CHOOSER = LAUNCHER.removesuffix("Launcher")
PROBE = {"systemResolution": LAUNCHER, "resolutionStatus": "chooser", "receiverCandidate": True}
LABEL = reading.RECEIVER_LABEL


def frame(*nodes):
    root = ET.Element("hierarchy")
    for node in nodes:
        attrs = {"package": SYSTEM, "class": "android.view.View", "text": "", "content-desc": "", "enabled": "true",
                 "bounds": "[15,400][190,450]", **node}
        label = attrs.pop("label-child", None)
        parent = ET.SubElement(root, "node", attrs)
        if label is not None:
            ET.SubElement(parent, "node", {**attrs, "resource-id": "android:id/text1", "text": label})
    return reading.Frame(ET.tostring(root))


def bounded_poll(_, sample):
    for _ in range(5):
        result = sample()
        if result is not None:
            return result
    raise RuntimeError("fixture timeout")


class ChooserQaTest(unittest.TestCase):
    def test_resolver_launcher_and_alias_target_only_from_system_resolution(self):
        foreground = "  mResumedActivity: ActivityRecord{af0 u0 dev.bangent.app/.MainActivity t1}\n"
        foreground += f"    topResumedActivity=ActivityRecord{{af1 u0 {LAUNCHER} t2}}\n"
        self.assertEqual(reading.foreground_activity(foreground), LAUNCHER)
        self.assertTrue(reading.trusted_chooser(PROBE, LAUNCHER))
        self.assertTrue(reading.trusted_chooser(PROBE, CHOOSER))
        self.assertFalse(reading.trusted_chooser(PROBE, "android/com.android.internal.app.ChooserActivity"))
        self.assertFalse(reading.trusted_chooser({**PROBE, "resolutionStatus": "not-system"}, LAUNCHER))
        ambiguous = foreground + "    topResumedActivity=ActivityRecord{af2 u0 fake/.ChooserActivity t3}\n"
        self.assertIsNone(reading.foreground_activity(ambiguous))

    def test_package_manager_probes_exact_mime_and_receiver(self):
        receiver = f"{reading.RECEIVER}/.MarkdownReceiver"
        for output, expected in ((receiver, True), (receiver + "Backup", False), ("No activities found", False),
                                 (None, None), ("unexpected output", None)):
            with self.subTest(output=output), patch.object(reading, "probe_adb", side_effect=[LAUNCHER, f"package:{SYSTEM}", output]) as adb:
                self.assertEqual(reading.chooser_probe(), {**PROBE, "receiverCandidate": expected})
                self.assertEqual(adb.call_args.args[-4:], ("-a", "android.intent.action.SEND", "-t", "text/markdown"))
        with patch.object(reading, "probe_adb", side_effect=[LAUNCHER, f"package:{SYSTEM}.not-the-system-resolver", receiver]):
            self.assertEqual(reading.chooser_probe(), {"systemResolution": None, "resolutionStatus": "not-system",
                                                       "receiverCandidate": True})

    def test_browses_only_resolver_grid_then_uses_fresh_verified_target(self):
        target = {"label-child": LABEL, "resource-id": "android:id/item", "clickable": "true"}
        grid = {"resource-id": "android:id/resolver_list", "scrollable": "true", "bounds": "[0,250][400,800]"}
        wrong_package = {**target, "package": "other.app"}
        embedded = {**target, "label-child": "Other app: " + LABEL}
        preview = {"text": LABEL, "resource-id": "android:id/text1"}
        updated_target = {**target, "bounds": "[210,400][390,450]"}
        qa = reading.ReadingQa(None, share=True)
        qa.share_probe = PROBE
        with (patch.object(qa, "foreground", return_value=LAUNCHER),
              patch.object(qa, "diagnostic_frame", side_effect=[frame(grid, wrong_package, embedded),
                                                               frame(preview, target), frame(updated_target)]),
              patch.object(qa, "capture") as capture, patch.object(reading, "until", bounded_poll),
              patch.object(reading, "adb") as adb):
            component, selected = qa.chooser("delivery")
        self.assertEqual(component, LAUNCHER)
        self.assertEqual(selected["bounds"], updated_target["bounds"])
        adb.assert_called_once_with("shell", "input", "swipe", "200", "690", "200", "360", "500")
        capture.assert_called_once_with("share-chooser")

    def test_never_uses_wrong_or_ambiguous_target_or_untrusted_foreground(self):
        tile = {"content-desc": LABEL, "resource-id": "android:id/item", "clickable": "true"}
        grid = {"resource-id": "android:id/resolver_list", "scrollable": "true", "bounds": "[0,250][400,800]"}
        cases = [(PROBE, "other.app/.ChooserActivity", frame(tile, grid)),
                 ({**PROBE, "receiverCandidate": False}, CHOOSER, frame(tile, grid)),
                 (PROBE, CHOOSER, frame(tile, tile, grid)),
                 (PROBE, CHOOSER, frame({**tile, "resource-id": "android:id/title"}, grid))]
        for probe, activity, tree in cases:
            with self.subTest(probe=probe, activity=activity), tempfile.TemporaryDirectory() as tmp:
                qa = reading.ReadingQa(Path(tmp), share=True)
                qa.share_probe = probe
                with (patch.object(qa, "foreground", return_value=activity),
                      patch.object(qa, "diagnostic_frame", return_value=tree), patch.object(reading, "until", bounded_poll),
                      patch.object(qa, "capture") as capture, patch.object(reading, "adb") as adb,
                      patch.object(reading, "system_package", return_value=False)):
                    with self.assertRaisesRegex(RuntimeError, "fixture timeout"):
                        qa.chooser("cancel")
                adb.assert_not_called()
                capture.assert_not_called()
                evidence = qa.timeline["chooser-cancel-failure"]
                self.assertEqual(evidence["browseSwipes"], 0)
                self.assertEqual(evidence["lastTrustedUi"] is not None, activity == CHOOSER)

    def test_reports_foreground_without_tree_and_app_failure_without_copying_text(self):
        app_failure = frame({"package": reading.APP, "text": "Could not share the Markdown file."},
                            {"package": reading.APP, "text": "synthetic-private-body@example.test"})
        with tempfile.TemporaryDirectory() as tmp:
            qa = reading.ReadingQa(Path(tmp), share=True)
            qa.share_probe = PROBE
            with (patch.object(qa, "foreground", side_effect=[CHOOSER, reading.MAIN_ACTIVITY]),
                  patch.object(qa, "diagnostic_frame", side_effect=[None, app_failure]),
                  patch.object(reading, "until", bounded_poll), patch.object(reading, "adb") as adb):
                with self.assertRaisesRegex(RuntimeError, "terminal app status: share-failed"):
                    qa.chooser("delivery")
            adb.assert_not_called()
            evidence_path = Path(tmp) / "reading-evidence.json"
            raw = evidence_path.read_text()
            self.assertNotIn("synthetic-private-body", raw)
            evidence = json.loads(raw)["chooser-delivery-failure"]
            self.assertEqual(evidence["foreground"], reading.MAIN_ACTIVITY)
            self.assertEqual(evidence["trustedForegroundSamples"], 1)
            self.assertEqual(evidence["unavailableFrames"], 1)
            self.assertEqual(evidence["appStates"], ["share-failed"])
            self.assertIsNone(evidence["lastTrustedUi"])

    def test_connect_timeout_publishes_only_setup_signals(self):
        origin = "http://127.0.0.1:34012"
        connect_screen = frame({"package": reading.APP, "text": "Your agent, your server"},
                               {"package": reading.APP, "text": origin, "class": "android.widget.EditText"},
                               {"package": reading.APP, "text": "Network error: synthetic-private-detail"},
                               {"package": reading.APP, "text": "Connect", "enabled": "false"})
        with tempfile.TemporaryDirectory() as tmp:
            qa = reading.ReadingQa(Path(tmp), share=True)
            qa.origin = origin
            with (patch.object(qa, "launch"), patch.object(qa, "tap"), patch.object(qa, "type_text"),
                  patch.object(qa, "back"), patch.object(qa, "click") as click,
                  patch.object(qa, "foreground", return_value=reading.MAIN_ACTIVITY),
                  patch.object(qa, "diagnostic_frame", return_value=connect_screen),
                  patch.object(qa, "ui", side_effect=[connect_screen, RuntimeError("login timeout")])):
                with self.assertRaisesRegex(RuntimeError, "login timeout"):
                    qa.login()
            click.assert_called_once_with("Connect")
            raw = (Path(tmp) / "reading-evidence.json").read_text()
            self.assertNotIn(origin, raw)
            self.assertNotIn("synthetic-private-detail", raw)
            evidence = json.loads(raw)["connect-failure"]
            self.assertEqual(evidence["screens"], ["connect"])
            self.assertTrue(evidence["networkError"] and evidence["fixtureAddressExact"])
            self.assertFalse(evidence["connectEnabled"])


if __name__ == "__main__":
    unittest.main()
