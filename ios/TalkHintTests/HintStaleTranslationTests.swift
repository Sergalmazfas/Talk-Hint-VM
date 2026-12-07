import XCTest
import UIKit
@testable import TalkHint

/// 028 — a new accepted EN snapshot never shows the previous RU underneath.
/// Real InCallViewController + real CallHintStream/HintRevisionGate fed by a
/// fake socket. Fixtures only: no network, no microphone, no call.
final class HintStaleTranslationTests: XCTestCase {

    typealias PushSocket = SharedHintPipelineTests.PushSocket

    static let sid = "CA0123456789abcdef0123456789abcdef"
    static let hintA = "6f1c1d2e-0000-4000-8000-00000000000a"
    static let hintB = "6f1c1d2e-0000-4000-8000-00000000000b"
    static let hintC = "6f1c1d2e-0000-4000-8000-00000000000c"

    // MARK: - Fixtures

    private struct Screen {
        let vc: InCallViewController
        let socket: PushSocket
        let stream: CallHintStream
        let window: UIWindow
        var banner: UIScrollView { find(vc.view, "card-suggestion") as! UIScrollView }
        var primary: UILabel { find(vc.view, "text-suggestion") as! UILabel }
        var secondary: UILabel { find(vc.view, "text-suggestion-translation") as! UILabel }
        var toggle: UIButton { find(vc.view, "button-hint-translation") as! UIButton }
        var choiceStack: UIStackView { find(vc.view, "stack-choice-buttons") as! UIStackView }
        var pills: [HintChoiceButton] { choiceStack.arrangedSubviews.compactMap { $0 as? HintChoiceButton } }
        func close() { stream.disconnect(); window.isHidden = true }
    }

    private static func all(_ root: UIView, _ id: String) -> [UIView] {
        (root.accessibilityIdentifier == id ? [root] : []) + root.subviews.flatMap { all($0, id) }
    }

    private static func find(_ root: UIView, _ id: String) -> UIView? { all(root, id).first }

    private func makeScreen(callSid: String? = nil) -> Screen {
        let socket = PushSocket()
        let stream = CallHintStream(tokenProvider: { "t" }, socketFactory: { _ in socket })
        stream.activeCallSid = callSid
        let vc = InCallViewController(callerName: "Tester", hintStream: stream)
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        window.rootViewController = vc
        window.makeKeyAndVisible()
        vc.view.layoutIfNeeded()
        return Screen(vc: vc, socket: socket, stream: stream, window: window)
    }

    private func pump(_ seconds: TimeInterval = 0.03) {
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
    }

    private func frame(_ en: String, ru: String = "", hintId: String = hintA, revision: Int = 1,
                       epoch: Int = 2, final: Bool = false, callSid: String = sid,
                       utterance: Int = 2_000_001) -> [String: Any] {
        ["type": "suggestion", "provider": "deepHint", "model": "gpt-5.6-terra",
         "callSid": callSid, "utteranceId": utterance, "epoch": epoch, "hintId": hintId,
         "hintRevision": revision, "hintPhase": final ? "final" : "streaming", "contractVersion": 2,
         "englishComplete": final, "sourceTurnIndex": 0,
         "en": en, "translation": ru, "hintType": "SAY"]
    }

    private func choice(_ a: (String, String), _ b: (String, String), hintId: String, revision: Int,
                        final: Bool = true, utterance: Int = 2_000_001) -> [String: Any] {
        var f = frame("\(a.0) / \(b.0)", hintId: hintId, revision: revision, final: final, utterance: utterance)
        f["hintType"] = "CHOICE"
        f["options"] = [["label": "A", "en": a.0, "translation": a.1],
                        ["label": "B", "en": b.0, "translation": b.1]]
        return f
    }

    private func invalidated(epoch: Int) -> [String: Any] {
        ["type": "hint_invalidated", "provider": "deepHint", "callSid": Self.sid, "epoch": epoch,
         "utteranceId": 2_000_002, "retainUntilReplacement": true, "contractVersion": 2]
    }

    /// Every non-empty text the user can currently SEE inside the hint card.
    private func visibleTexts(_ s: Screen) -> [String] {
        func walk(_ v: UIView) -> [String] {
            let own = (v as? UILabel).flatMap { label -> String? in
                guard HintVisibility.isVisible(label), let t = label.text, !t.isEmpty else { return nil }
                return t
            }
            return (own.map { [$0] } ?? []) + v.subviews.flatMap(walk)
        }
        return walk(s.banner)
    }

    /// The SAY RU line after showSuggestion AND updateHintTranslation finished.
    private func assertNoRU(_ s: Screen, _ message: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(s.secondary.text, "", "RU text really empty: \(message)", file: file, line: line)
        XCTAssertTrue(s.secondary.isHidden, "RU line hidden: \(message)", file: file, line: line)
        XCTAssertFalse(HintVisibility.isVisible(s.secondary), message, file: file, line: line)
    }

    private func assertRU(_ s: Screen, _ ru: String, visible: Bool = true, _ message: String,
                          file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(s.secondary.text, ru, message, file: file, line: line)
        XCTAssertEqual(s.secondary.isHidden, !visible, message, file: file, line: line)
    }

    // MARK: - 1/2. New EN without RU clears the old RU (new card and same-hintId revision)

    func testNewEnglishWithoutRussianClearsPreviousRussianOnSameScreen() {
        let s = makeScreen()
        defer { s.close() }
        s.socket.deliver(frame("EN1", ru: "RU1", revision: 1, final: true))
        pump()
        XCTAssertEqual(s.primary.text, "EN1")
        assertRU(s, "RU1", "baseline pair")
        let bannerId = ObjectIdentifier(s.banner)
        let cards = Self.all(s.vc.view, "card-suggestion").count

        // New hintId, streaming EN with "" RU (decoded to nil): EN shows at once, old RU gone.
        s.socket.deliver(frame("EN2", hintId: Self.hintB, revision: 1))
        pump()
        XCTAssertEqual(s.primary.text, "EN2", "EN is not delayed waiting for RU")
        XCTAssertFalse(s.primary.isHidden)
        assertNoRU(s, "new hintId EN2/nil")
        XCTAssertTrue(s.toggle.isHidden, "no translation → no toggle")
        XCTAssertFalse(visibleTexts(s).contains("RU1"))

        // Final of the same snapshot brings RU2 only.
        s.socket.deliver(frame("EN2", ru: "RU2", hintId: Self.hintB, revision: 2, final: true))
        pump()
        XCTAssertEqual(s.primary.text, "EN2", "EN unchanged by its own RU")
        assertRU(s, "RU2", "final EN2/RU2")
        XCTAssertTrue(visibleTexts(s).contains("RU2"))
        XCTAssertFalse(visibleTexts(s).contains("RU1"))

        // A revision of the CURRENT hintId with new EN and no RU also clears.
        s.socket.deliver(frame("EN3", hintId: Self.hintB, revision: 3))
        pump()
        XCTAssertEqual(s.primary.text, "EN3")
        assertNoRU(s, "same hintId revision EN3/nil")
        s.socket.deliver(frame("EN3", ru: "RU3", hintId: Self.hintB, revision: 4, final: true))
        pump()
        assertRU(s, "RU3", "final EN3/RU3")

        XCTAssertEqual(ObjectIdentifier(s.banner), bannerId, "same card, no second card")
        XCTAssertEqual(Self.all(s.vc.view, "card-suggestion").count, cards)
        XCTAssertEqual(s.socket.sentTypes("suggestion_ack").count, 1, "no extra ACK per revision")
    }

    func testDelegateNilAndEmptyStringTranslationBothClearTheLabel() {
        for missing in [nil, ""] as [String?] {
            let s = makeScreen()
            defer { s.close() }
            s.vc.callHintStream(s.stream, didReceive: .suggestion(en: "EN1", translation: "RU1", options: nil))
            assertRU(s, "RU1", "baseline")
            s.vc.callHintStream(s.stream, didReceive: .suggestion(en: "EN2", translation: missing, options: nil))
            XCTAssertEqual(s.primary.text, "EN2")
            assertNoRU(s, "translation=\(String(describing: missing))")
            s.vc.view.layoutIfNeeded()
            assertNoRU(s, "after layout, translation=\(String(describing: missing))")
            // Same path through the fast-phrase entry of showSuggestion.
            s.vc.callHintStream(s.stream, didReceive: .fastPhrase(text: "EN3", translation: "RU3"))
            assertRU(s, "RU3", "fast phrase with RU")
            s.vc.callHintStream(s.stream, didReceive: .fastPhrase(text: "EN4", translation: missing))
            assertNoRU(s, "fast phrase translation=\(String(describing: missing))")
        }
    }

    // MARK: - 3. Collapse / expand never resurrects RU1

    func testCollapsedTranslationNeverBringsBackOldRussian() {
        let s = makeScreen()
        defer { s.close() }
        s.socket.deliver(frame("EN1", ru: "RU1", revision: 1, final: true))
        pump()
        s.toggle.sendActions(for: .touchUpInside) // collapse
        XCTAssertTrue(s.secondary.isHidden)
        let collapsedTitle = s.toggle.title(for: .normal)

        s.socket.deliver(frame("EN2", hintId: Self.hintB, revision: 1))
        pump()
        assertNoRU(s, "EN2 while collapsed")
        // Expand (even through the hidden toggle): RU1 must not come back.
        s.toggle.sendActions(for: .touchUpInside)
        assertNoRU(s, "expanded after EN2/nil")
        XCTAssertFalse(visibleTexts(s).contains("RU1"))
        s.toggle.sendActions(for: .touchUpInside) // collapse again
        XCTAssertEqual(s.toggle.title(for: .normal), collapsedTitle, "collapse state is not reset")

        // RU2 arriving while collapsed stays hidden until the normal expand.
        s.socket.deliver(frame("EN2", ru: "RU2", hintId: Self.hintB, revision: 2, final: true))
        pump()
        assertRU(s, "RU2", visible: false, "RU2 while collapsed")
        XCTAssertFalse(s.toggle.isHidden, "toggle offered for RU2")
        XCTAssertEqual(s.toggle.title(for: .normal), collapsedTitle)
        s.toggle.sendActions(for: .touchUpInside)
        assertRU(s, "RU2", "RU2 after expand")
        XCTAssertFalse(visibleTexts(s).contains("RU1"))
    }

    // MARK: - 4. CHOICE ↔ SAY

    func testChoiceAndSayTransitionsNeverShowAPreviousRussian() {
        let s = makeScreen()
        defer { s.close() }
        s.socket.deliver(frame("Say one", ru: "RU-say", revision: 1, final: true))
        pump()
        assertRU(s, "RU-say", "SAY baseline")

        s.socket.deliver(choice(("Yes", "RU-yes"), ("No", "RU-no"), hintId: Self.hintB, revision: 1))
        pump()
        XCTAssertEqual(s.pills.count, 2)
        XCTAssertEqual(s.pills.map { $0.translationLabel.text }, ["RU-yes", "RU-no"])
        XCTAssertTrue(s.secondary.isHidden, "SAY line hidden in CHOICE")
        XCTAssertFalse(visibleTexts(s).contains("RU-say"))

        // A new CHOICE (new hintId, same two-pill layout) without RU.
        s.socket.deliver(choice(("Maybe", ""), ("Later", ""), hintId: Self.hintC, revision: 1, final: false))
        pump()
        XCTAssertEqual(s.pills.count, 2, "still exactly two buttons")
        XCTAssertEqual(s.pills.map { $0.englishLabel.text }, ["Maybe", "Later"])
        XCTAssertTrue(s.pills.allSatisfy { $0.translationLabel.text == "" && $0.translationLabel.isHidden })
        let visible = visibleTexts(s)
        for old in ["RU-say", "RU-yes", "RU-no"] { XCTAssertFalse(visible.contains(old), old) }
        XCTAssertTrue(s.toggle.isHidden)

        // CHOICE → SAY without RU: buttons gone, no old RU anywhere.
        let sayHint = "6f1c1d2e-0000-4000-8000-0000000000dd"
        s.socket.deliver(frame("Say two", hintId: sayHint, revision: 1))
        pump()
        XCTAssertTrue(s.choiceStack.isHidden)
        XCTAssertTrue(s.pills.isEmpty, "stale buttons removed")
        XCTAssertEqual(s.primary.text, "Say two")
        assertNoRU(s, "CHOICE→SAY/nil")
        for old in ["RU-say", "RU-yes", "RU-no"] { XCTAssertFalse(visibleTexts(s).contains(old), old) }

        // SAY → CHOICE (with RU) → SAY/nil once more.
        let choice2 = "6f1c1d2e-0000-4000-8000-0000000000ee"
        let say3 = "6f1c1d2e-0000-4000-8000-0000000000ff"
        s.socket.deliver(choice(("Fine", "RU-fine"), ("Bad", "RU-bad"), hintId: choice2, revision: 1))
        pump()
        XCTAssertEqual(s.pills.count, 2)
        s.socket.deliver(frame("Say three", hintId: say3, revision: 1))
        pump()
        assertNoRU(s, "SAY→CHOICE→SAY/nil")
        XCTAssertTrue(s.pills.isEmpty)
        for old in ["RU-fine", "RU-bad", "RU-say"] { XCTAssertFalse(visibleTexts(s).contains(old), old) }
    }

    // MARK: - 5. Stale frames are dropped by the existing gate before render/ACK

    func testLateOrForeignFramesNeverReplaceTheCurrentPair() {
        let s = makeScreen(callSid: Self.sid)
        defer { s.close() }
        s.socket.deliver(frame("OLD", ru: "RU-old", hintId: Self.hintA, revision: 1, final: true))
        pump()
        s.socket.deliver(frame("NEW", hintId: Self.hintB, revision: 2, epoch: 3, utterance: 2_000_002))
        pump()
        assertNoRU(s, "current NEW/nil")
        let acks = s.socket.sentTypes("suggestion_ack").count
        XCTAssertEqual(acks, 2)

        let late: [(String, [String: Any])] = [
            ("duplicate revision", frame("OLD", ru: "RU-old", hintId: Self.hintB, revision: 2, epoch: 3,
                                         final: true, utterance: 2_000_002)),
            ("older revision", frame("OLD", ru: "RU-old", hintId: Self.hintB, revision: 1, epoch: 3,
                                     final: true, utterance: 2_000_002)),
            ("retired hintId", frame("OLD", ru: "RU-old", hintId: Self.hintA, revision: 9, epoch: 3,
                                     final: true, utterance: 2_000_003)),
            ("smaller epoch", frame("OLD", ru: "RU-old", hintId: Self.hintC, revision: 1, epoch: 2,
                                    final: true, utterance: 2_000_004)),
            ("other callSid", frame("OLD", ru: "RU-old", hintId: Self.hintC, revision: 1, epoch: 9,
                                    final: true, callSid: "CA" + String(repeating: "f", count: 32),
                                    utterance: 2_000_005)),
        ]
        for (name, f) in late {
            s.socket.deliver(f)
            pump()
            XCTAssertEqual(s.primary.text, "NEW", name)
            assertNoRU(s, name)
            XCTAssertEqual(s.vc.sharedHintOrigin?.hintId, Self.hintB, name)
            XCTAssertEqual(s.vc.sharedHintOrigin?.hintRevision, 2, name)
            XCTAssertEqual(s.socket.sentTypes("suggestion_ack").count, acks, "\(name): dropped before ACK")
        }
        // The real final of the current snapshot still lands.
        s.socket.deliver(frame("NEW", ru: "RU-new", hintId: Self.hintB, revision: 3, epoch: 3,
                               final: true, utterance: 2_000_002))
        pump()
        assertRU(s, "RU-new", "current final")
    }

    /// Production does not pin `activeCallSid`; there a late frame of the
    /// FINISHED call (after the next call's first card) is what the gate drops.
    func testLateRussianOfFinishedCallIsDroppedOnUnpinnedStream() {
        let s = makeScreen()
        defer { s.close() }
        let second = "CA" + String(repeating: "e", count: 32)
        s.socket.deliver(frame("OLD", ru: "RU-old", hintId: Self.hintA, revision: 1, final: true))
        pump()
        s.socket.deliver(frame("NEW", hintId: Self.hintB, revision: 1, epoch: 1, callSid: second,
                               utterance: 3_000_001))
        pump()
        XCTAssertEqual(s.primary.text, "NEW")
        assertNoRU(s, "second call NEW/nil")
        let acks = s.socket.sentTypes("suggestion_ack").count
        s.socket.deliver(frame("OLD", ru: "RU-old", hintId: Self.hintA, revision: 9, final: true,
                               utterance: 2_000_009))
        pump()
        XCTAssertEqual(s.primary.text, "NEW", "late frame of finished call dropped")
        assertNoRU(s, "late RU of finished call")
        XCTAssertEqual(s.socket.sentTypes("suggestion_ack").count, acks)
    }

    // MARK: - 6. Invalidation retains the pair; restore applies its own pair

    func testInvalidationKeepsPairNewEnglishClearsAndRestoreBringsItsOwnPair() {
        let s = makeScreen()
        defer { s.close() }
        s.socket.deliver(frame("EN-old", ru: "RU-old", revision: 1, final: true))
        pump()
        s.socket.deliver(invalidated(epoch: 3))
        pump()
        XCTAssertTrue(s.vc.sharedHintSuperseded)
        XCTAssertEqual(s.primary.text, "EN-old", "retainUntilReplacement")
        assertRU(s, "RU-old", "pair retained without a new snapshot")
        pump(0.3)
        assertRU(s, "RU-old", "no timer clears the pair")

        s.socket.deliver(frame("EN-draft", hintId: Self.hintB, revision: 1, epoch: 3, utterance: 2_000_002))
        pump()
        XCTAssertEqual(s.primary.text, "EN-draft")
        assertNoRU(s, "new EN without RU after invalidation")

        // Accepted restore: current hintId/epoch, higher revision, its own consistent pair.
        s.socket.deliver(frame("EN-old", ru: "RU-old", hintId: Self.hintB, revision: 2, epoch: 3,
                               final: true, utterance: 2_000_002))
        pump()
        XCTAssertEqual(s.primary.text, "EN-old")
        assertRU(s, "RU-old", "restored pair")
    }

    // MARK: - 7. All 44 captured Mint structural streams (149 SAY snapshots)

    private struct MintFixture: Decodable {
        let encoding: [String]
        let rows: [Row]
        struct Row: Decodable {
            let call: Int, turn: Int, frames: [[Int]]
            init(from decoder: Decoder) throws {
                var c = try decoder.unkeyedContainer()
                call = try c.decode(Int.self)
                turn = try c.decode(Int.self)
                frames = try c.decode([[Int]].self)
            }
        }
    }

    private func fixtureURL() -> URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().appendingPathComponent("scripts/fixtures/mint-step4-ru-frames.json")
    }

    func testAllCapturedMintStreamsNeverShowStaleRussian() throws {
        let data = try Data(contentsOf: fixtureURL())
        let fixture = try JSONDecoder().decode(MintFixture.self, from: data)
        XCTAssertEqual(fixture.encoding, ["hintIdOrdinal", "epoch", "hintRevision", "englishToken",
                                          "translationTokenOrZero", "final"])
        XCTAssertEqual(fixture.rows.count, 44)
        XCTAssertEqual(fixture.rows.reduce(0) { $0 + $1.frames.count }, 149)
        XCTAssertEqual(fixture.rows.filter { $0.frames.isEmpty }.count, 4)

        func uuid(_ ordinal: Int) -> String { String(format: "6f1c1d2e-0000-4000-8000-%012x", 0x28_0000 + ordinal) }
        func sid(_ call: Int) -> String { "CA" + String(format: "%032x", 0x28_0000 + call) }

        var screens: [Int: Screen] = [:]
        defer { screens.values.forEach { $0.close() } }
        var checked = 0, withRU = 0, cleared = 0
        var emptyTurnsSeen = 0
        var turnsWithFrames: [Int: Int] = [:]
        var bannerIds: [Int: ObjectIdentifier] = [:]
        for row in fixture.rows {
            if screens[row.call] == nil { screens[row.call] = makeScreen(callSid: sid(row.call)) }
            let s = screens[row.call]!
            if row.frames.isEmpty {
                // An empty stream delivers nothing: same pair, not a new card.
                let before = (s.primary.text, s.secondary.text, s.secondary.isHidden, s.banner.isHidden)
                pump(0.01)
                let after = (s.primary.text, s.secondary.text, s.secondary.isHidden, s.banner.isHidden)
                XCTAssertTrue(before == after, "empty turn \(row.call)/\(row.turn) changes nothing")
                emptyTurnsSeen += 1
                continue
            }
            turnsWithFrames[row.call, default: 0] += 1
            for packet in row.frames {
                let (hint, epoch, revision, enTok, ruTok, isFinal) =
                    (packet[0], packet[1], packet[2], packet[3], packet[4], packet[5] == 1)
                let en = "EN-\(enTok)"
                let ru = ruTok == 0 ? "" : "RU-\(ruTok)"
                s.socket.deliver(frame(en, ru: ru, hintId: uuid(hint), revision: revision, epoch: epoch,
                                       final: isFinal, callSid: sid(row.call),
                                       utterance: 2_800_000 + row.call * 1_000 + row.turn))
                pump(0.01)
                let where_ = "call \(row.call) turn \(row.turn) packet \(packet)"
                XCTAssertEqual(s.vc.sharedHintOrigin?.hintId, uuid(hint), "accepted: \(where_)")
                XCTAssertEqual(s.vc.sharedHintOrigin?.hintRevision, revision, where_)
                XCTAssertEqual(s.primary.text, en, "EN exactly this snapshot: \(where_)")
                XCTAssertFalse(s.primary.isHidden, where_)
                XCTAssertEqual(s.secondary.text, ru, "RU exactly this snapshot: \(where_)")
                XCTAssertEqual(s.secondary.isHidden, ru.isEmpty, where_)
                let visibleRU = visibleTexts(s).filter { $0.hasPrefix("RU-") }
                XCTAssertEqual(visibleRU, ru.isEmpty ? [] : [ru], "no stale RU visible: \(where_)")
                if bannerIds[row.call] == nil { bannerIds[row.call] = ObjectIdentifier(s.banner) }
                XCTAssertEqual(ObjectIdentifier(s.banner), bannerIds[row.call], "same card: \(where_)")
                checked += 1
                if ru.isEmpty { cleared += 1 } else { withRU += 1 }
            }
        }
        XCTAssertEqual(checked, 149)
        XCTAssertEqual(emptyTurnsSeen, 4)
        XCTAssertGreaterThan(cleared, 0)
        XCTAssertGreaterThan(withRU, 0)
        for (call, s) in screens {
            XCTAssertEqual(s.socket.sentTypes("suggestion_ack").count, turnsWithFrames[call],
                           "one ACK per non-empty turn; empty turns are not new cards (call \(call))")
        }
    }

    // MARK: - 8. Real test-screen snapshots

    func testSnapshotsOfRealInCallScreen() throws {
        let s = makeScreen()
        defer { s.close() }
        s.socket.deliver(frame("Could you confirm the total amount, please?",
                               ru: "Не могли бы вы подтвердить общую сумму?", revision: 1, final: true))
        pump()
        s.socket.deliver(frame("Which day works best for the delivery?", hintId: Self.hintB, revision: 1))
        pump()
        assertNoRU(s, "snapshot 1")
        try snapshot(s, "028-1-new-en-without-ru")

        s.socket.deliver(frame("Which day works best for the delivery?", ru: "Какой день удобнее для доставки?",
                               hintId: Self.hintB, revision: 2, final: true))
        pump()
        assertRU(s, "Какой день удобнее для доставки?", "snapshot 2")
        try snapshot(s, "028-2-final-with-new-ru")

        s.toggle.sendActions(for: .touchUpInside) // collapse
        s.socket.deliver(frame("Is Tuesday morning okay for you?", hintId: Self.hintC, revision: 1))
        pump()
        s.toggle.sendActions(for: .touchUpInside) // expand after nil
        assertNoRU(s, "snapshot 3")
        try snapshot(s, "028-3-expanded-after-nil")

        s.socket.deliver(choice(("Yes, Tuesday works", "Да, вторник подходит"), ("No, Wednesday", "Нет, в среду"),
                                hintId: "6f1c1d2e-0000-4000-8000-0000000000d1", revision: 1, utterance: 2_000_002))
        pump()
        s.socket.deliver(frame("Great, see you then.", hintId: "6f1c1d2e-0000-4000-8000-0000000000d2",
                               revision: 1, utterance: 2_000_003))
        pump()
        assertNoRU(s, "snapshot 4")
        XCTAssertTrue(s.pills.isEmpty)
        try snapshot(s, "028-4-choice-to-say")
    }

    private func snapshot(_ s: Screen, _ name: String) throws {
        s.window.layoutIfNeeded()
        pump(0.2) // let the full layout commit before capturing
        let format = UIGraphicsImageRendererFormat()
        format.scale = 3
        let cardRect = s.banner.convert(s.banner.bounds, to: s.window)
        XCTAssertGreaterThan(cardRect.height, 20, name)
        var image = UIGraphicsImageRenderer(size: s.window.bounds.size, format: format).image { _ in
            _ = s.window.drawHierarchy(in: s.window.bounds, afterScreenUpdates: true)
        }
        if distinctColours(image, in: cardRect) <= 8 {
            // The hosted test window can return a blank on-screen capture; render
            // the same committed layer tree instead (still the real UIKit views).
            image = UIGraphicsImageRenderer(size: s.window.bounds.size, format: format).image { context in
                s.window.layer.render(in: context.cgContext)
            }
        }
        // Not an empty capture: the card region must contain several distinct colours.
        XCTAssertGreaterThan(distinctColours(image, in: cardRect), 8, "\(name): blank capture")
        let attachment = XCTAttachment(image: image)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir = ProcessInfo.processInfo.environment["TALKHINT_028_SNAPSHOT_DIR"], let png = image.pngData() {
            try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            try? png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
        }
    }

    private func distinctColours(_ image: UIImage, in rect: CGRect) -> Int {
        guard let cg = image.cgImage else { return 0 }
        let scale = image.scale
        let crop = CGRect(x: rect.minX * scale, y: rect.minY * scale,
                          width: rect.width * scale, height: rect.height * scale).integral
        guard let part = cg.cropping(to: crop) else { return 0 }
        let w = part.width, h = part.height
        var pixels = [UInt8](repeating: 0, count: w * h * 4)
        guard let ctx = CGContext(data: &pixels, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                  space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return 0 }
        ctx.draw(part, in: CGRect(x: 0, y: 0, width: w, height: h))
        var seen = Set<UInt32>()
        var i = 0
        while i < pixels.count && seen.count < 64 {
            seen.insert(UInt32(pixels[i]) << 16 | UInt32(pixels[i + 1]) << 8 | UInt32(pixels[i + 2]))
            i += 4 * 7
        }
        return seen.count
    }
}
