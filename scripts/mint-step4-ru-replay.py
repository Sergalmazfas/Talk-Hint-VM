#!/usr/bin/env python3
"""Offline CONTRACT model, not Swift/UIKit execution. No providers/DB/network.

Before mirrors showSuggestion + updateHintTranslation at 283014a3.
After models the ONE proposed change: assign empty RU as well as nonempty.
Mint fixture retains frame identity/order/equality, no original speech strings.
"""
import argparse
import html
import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parent.parent
FIXTURE = ROOT / "scripts/fixtures/mint-step4-ru-frames.json"


class Card:
    def __init__(self, fixed, call=1):
        self.fixed, self.call = fixed, call
        self.hint = None
        self.epoch = self.revision = 0
        self.retired = set()
        self.en = self.ru = ""
        self.options = []
        self.collapsed = False

    @property
    def visible_ru(self):
        if self.collapsed:
            return []
        return [ru for _, ru in self.options if ru] if self.options else ([self.ru] if self.ru else [])

    def apply(self, call, packet, options=None):
        hint, epoch, revision, en, ru, _final = packet
        if call != self.call or epoch < self.epoch:
            return False
        if hint == self.hint:
            if revision <= self.revision:
                return False
        elif hint in self.retired:
            return False
        elif self.hint is not None:
            self.retired.add(self.hint)
        self.hint, self.epoch, self.revision = hint, epoch, revision
        self.en = en
        self.options = options or []
        if not self.options and (self.fixed or ru):
            self.ru = ru or ""
        # Native final updateHintTranslation derives visibility from OLD text,
        # not the earlier isHidden=true. Thus preserving self.ru is the bug.
        return True

    def invalidate(self, epoch):
        self.epoch = max(self.epoch, epoch)
        # Existing retainUntilReplacement: keep the old EN/RU PAIR.


def replay():
    rows = json.loads(FIXTURE.read_text())["rows"]
    states = {call: (Card(False, call), Card(True, call)) for call in (1, 2)}
    result = []
    for call, turn, packets in rows:
        before, after = states[call]
        old_bad = new_bad = 0
        first_bad = None
        for packet in packets:
            assert before.apply(call, packet) and after.apply(call, packet)
            expected = [packet[4]] if packet[4] else []
            old_wrong = before.visible_ru != expected
            old_bad += old_wrong
            new_bad += after.visible_ru != expected
            assert before.en == after.en == packet[3]  # EN never delayed/changed
            if old_wrong and first_bad is None:
                first_bad = {"EN": packet[3], "oldRU": before.visible_ru, "newRU": expected}
        result.append({"call": call, "guestTurn": turn, "frames": len(packets),
                       "beforeStaleRU": old_bad, "targetStaleRU": new_bad,
                       "firstMismatchTokens": first_bad,
                       "finalENUnchanged": before.en == after.en,
                       "note": "retain previous pair; no new frame" if not packets else
                               "clear missing RU only" if old_bad else "no old RU exposure"})
    return result


class ContractTests(unittest.TestCase):
    def test_two_function_regression(self):
        old, new = Card(False), Card(True)
        for card in (old, new):
            card.apply(1, [1, 1, 1, "Old EN", "Старый RU", 1])
            card.apply(1, [2, 2, 1, "New EN", "", 0])
        self.assertEqual(old.visible_ru, ["Старый RU"])
        self.assertEqual(new.visible_ru, [])

    def test_nil_empty_same_id_and_new_id(self):
        for missing in (None, ""):
            for hint in (1, 2):
                card = Card(True)
                card.apply(1, [1, 1, 1, "EN1", "RU1", 1])
                card.apply(1, [hint, 2, 2, "EN2", missing, 0])
                self.assertEqual(card.ru, "")
                self.assertEqual(card.visible_ru, [])
                card.apply(1, [hint, 2, 3, "EN2", "RU2", 1])
                self.assertEqual(card.visible_ru, ["RU2"])

    def test_toggle_cannot_resurrect_ru(self):
        card = Card(True)
        card.apply(1, [1, 1, 1, "EN1", "RU1", 1])
        card.collapsed = True
        card.apply(1, [2, 2, 1, "EN2", "", 0])
        card.collapsed = False
        self.assertEqual(card.visible_ru, [])
        card.collapsed = True
        card.apply(1, [2, 2, 2, "EN2", "RU2", 1])
        self.assertEqual(card.visible_ru, [])
        card.collapsed = False
        self.assertEqual(card.visible_ru, ["RU2"])

    def test_stale_duplicate_retired_other_call(self):
        card = Card(True)
        card.apply(1, [1, 1, 1, "OLD", "RU-old", 1])
        card.apply(1, [2, 2, 2, "NEW", "", 0])
        for call, packet in [(1, [2, 2, 1, "OLD", "RU-old", 1]),
                             (1, [2, 2, 2, "OLD", "RU-old", 1]),
                             (1, [1, 3, 99, "OLD", "RU-old", 1]),
                             (1, [2, 1, 99, "OLD", "RU-old", 1]),
                             (2, [3, 3, 99, "OTHER", "RU-other", 1])]:
            self.assertFalse(card.apply(call, packet))
        self.assertEqual((card.en, card.visible_ru), ("NEW", []))

    def test_choice_say_and_back(self):
        card = Card(True)
        card.apply(1, [1, 1, 1, "OLD", "RU-old", 1])
        card.apply(1, [2, 2, 1, "CHOICE", "", 1], [("A", "А"), ("B", "Б")])
        self.assertEqual(card.visible_ru, ["А", "Б"])
        card.apply(1, [2, 2, 2, "CHOICE2", "", 0], [("C", ""), ("D", "")])
        self.assertEqual(card.visible_ru, [])
        card.apply(1, [3, 3, 1, "SAY", "", 0])
        self.assertEqual(card.visible_ru, [])

    def test_invalidation_keeps_pair_and_restored_frame_owns_ru(self):
        card = Card(True)
        card.apply(1, [1, 1, 1, "OLD", "RU-old", 1])
        card.invalidate(2)
        self.assertEqual((card.en, card.visible_ru), ("OLD", ["RU-old"]))
        card.apply(1, [2, 2, 1, "DRAFT", "", 0])
        self.assertEqual(card.visible_ru, [])
        card.apply(1, [2, 2, 2, "OLD", "RU-old", 1])
        self.assertEqual((card.en, card.visible_ru), ("OLD", ["RU-old"]))

    def test_all_44_captured_streams(self):
        rows = replay()
        self.assertEqual(len(rows), 44)
        self.assertEqual(sum(r["frames"] for r in rows), 149)
        self.assertEqual(sum(r["targetStaleRU"] for r in rows), 0)
        self.assertGreater(sum(r["beforeStaleRU"] for r in rows), 0)
        self.assertTrue(all(r["finalENUnchanged"] for r in rows))
        self.assertEqual(sum(not r["frames"] for r in rows), 4)


def render(out):
    out.mkdir(parents=True, exist_ok=True)
    rows = replay()
    summary = {"basis": "Captured149 SAY frames/44 STT turns; opaque string identity",
               "nativeSwiftExecuted": False, "serverChanged": False, "providerCalls": 0,
               "costUsd": 0, "rows": rows,
               "beforeStaleFrames": sum(r["beforeStaleRU"] for r in rows),
               "targetStaleFrames": sum(r["targetStaleRU"] for r in rows)}
    (out / "replay-44.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2))
    title = "Прочитал перед работой: паспорт v33, последние записи журнала решений07.12.2026, hint-experiments."
    body = title + "\n\n# Mint4 — контрактная модель, НЕ исправленный iPhone\n\n"
    body += "EN/RU заменены стабильными ID. До — логика showSuggestion/updateHintTranslation 283014a3; после — ожидаемая очистка из задания028. Без генерации/аудио/сети/БД; это не измерение скорости/качества. Ускорение отложено.\n\n"
    body += "|Mint/G|Кадров|До: старый RU|Цель после028|Первый пример ID|Причина|\n|---|---:|---:|---:|---|---|\n"
    for r in rows:
        body += f"|{r['call']}/G{r['guestTurn']}|{r['frames']}|{r['beforeStaleRU']}|{r['targetStaleRU']}|{r['firstMismatchTokens'] or '—'}|{r['note']}|\n"
    (out / "replay-44.md").write_text(body)
    (out / "replay-44.html").write_text('<html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mint4 контракт</title><style>body{font:15px system-ui;margin:20px;color:#173c39}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style><pre>' + html.escape(body) + "</pre></html>")
    print(json.dumps({k: v for k, v in summary.items() if k != "rows"}, ensure_ascii=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ROOT / "generated-artifacts/mint-step4")
    args = parser.parse_args()
    tests = unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(ContractTests))
    if not tests.wasSuccessful():
        raise SystemExit(1)
    render(args.out)
