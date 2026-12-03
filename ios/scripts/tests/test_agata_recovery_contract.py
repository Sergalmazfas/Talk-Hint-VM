"""Source contracts only; these do not compile Swift or prove device playback."""
import pathlib
import re
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[3]


class AgataRecoverySourceTests(unittest.TestCase):
    def test_localized_keys_match_and_generic_error_does_not_blame_connection(self):
        keys = []
        for language in ("en", "ru", "es", "kk", "uk"):
            source = (ROOT / f"ios/TalkHint/Resources/{language}.lproj/Agata.strings").read_text()
            pairs = re.findall(r'^"([^"]+)" = "([^"]*)";$', source, re.M)
            self.assertEqual(len(pairs), len({key for key, _ in pairs}))
            keys.append({key for key, _ in pairs})
            # 014: monthly limit with its code; no recovery/daily-budget texts.
            self.assertTrue({"monthlyLimit", "errorCode", "reviewRequired"} <= keys[-1])
            self.assertFalse({"checkPrevious", "recoveryReady", "budget"} & keys[-1])
            self.assertFalse("Check your connection" in dict(pairs)["error"])
        for actual in keys[1:]:
            self.assertEqual(keys[0], actual)

    def test_start_has_no_recovery_gate_and_never_stops_for_money(self):
        """014: recovery is not a permission to start; the server closes the previous voice."""
        self.assertFalse((ROOT / "ios/TalkHint/Chat/ChatAgataViewController.swift").exists())
        source = (ROOT / "ios/TalkHint/Chat/ChatAgataInline.swift").read_text()
        for gone in ("checkPrevious", "isRecovering", "recoverChatAgata", "onRecoveryOffer"):
            self.assertNotIn(gone, source)
        start = source.split("func start(conversationId:")[1].split("func stop()")[0]
        self.assertIn("requestRecordPermission", start)
        session = (ROOT / "ios/TalkHint/Chat/ChatAgataSession.swift").read_text()
        self.assertNotIn("budgetExceeded == true", session)
        api = (ROOT / "ios/TalkHint/Chat/ChatAgataAPI.swift").read_text()
        self.assertIn('"VOICE_MONTHLY_LIMIT_REACHED": return "monthlyLimit"', api)
        self.assertNotIn("/api/chat-v1/agata/recovery", api)


if __name__ == "__main__":
    unittest.main()
