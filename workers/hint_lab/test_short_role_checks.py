import unittest
from pydantic import ValidationError
from workers.hint_lab.pipeline import RoleChecks, checked_rows, normalized_role_report, TeamAnalysis

class ShortRoleChecksTest(unittest.TestCase):
    def payload(self):
        return {"checks": [{"action": n, "verdict": "верно", "reason": "Вывод подтверждён цитатой.",
                             "quote": "Hello"} for n in range(1, 5)]}
    def test_four_native_actions_normalize_to_code_contract(self):
        rows = checked_rows(RoleChecks.model_validate(self.payload()))
        self.assertEqual([r.duty for r in rows], [1,2,3,4])
        self.assertTrue(all(r.confirmed for r in rows))
    def test_unknown_stays_unknown_and_does_not_invent_quote(self):
        p = self.payload()
        for r in p["checks"]: r.update(verdict="недоказуемо", quote=None)
        self.assertTrue(all(r.confirmed is None for r in checked_rows(RoleChecks.model_validate(p))))
    def test_code_rejects_form_criticism_and_duplicate_actions(self):
        p = self.payload()
        p["checks"][0]["reason"] = "Нарушена схема поля done."
        with self.assertRaises(ValidationError): RoleChecks.model_validate(p)
        p = self.payload(); p["checks"][1]["action"] = 1
        with self.assertRaises(ValueError): checked_rows(RoleChecks.model_validate(p))
    def test_primary_report_has_uniform_fields_no_done_or_confirmed(self):
        p = {"duties_done":[{"duty":n,"done":True,"evidence":"Hello","note":None} for n in range(1,5)]}
        report = normalized_role_report("Паша", ["a","b","c","d"], p)
        self.assertEqual(len(report["actions"]), 4)
        self.assertNotIn("done", report["actions"][0])
        self.assertNotIn("confirmed", report["actions"][0])
        self.assertTrue(report["actions"][0]["performed"])
        self.assertTrue(TeamAnalysis.model_fields["teamReview"].is_required())

if __name__ == "__main__":
    unittest.main()
