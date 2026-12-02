import XCTest
import UIKit
@testable import TalkHint

/// 006: HintFox in the chat header is the fox picture (80 pt high, no circle or background),
/// Agata keeps the orb. Calm motion, state pictures, Reduce Motion turns the motion off.
@MainActor
final class ChatHintFoxTests: XCTestCase {
    private var windows: [UIWindow] = []

    override func tearDown() async throws {
        windows.forEach { $0.isHidden = true; $0.rootViewController = nil }
        windows = []
        try await super.tearDown()
    }
    private func host(_ view: UIView) throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 300)
        let root = UIViewController()
        window.rootViewController = root
        view.translatesAutoresizingMaskIntoConstraints = false
        root.view.addSubview(view)
        NSLayoutConstraint.activate([
            view.centerXAnchor.constraint(equalTo: root.view.centerXAnchor),
            view.topAnchor.constraint(equalTo: root.view.topAnchor, constant: 60),
        ])
        window.isHidden = false
        windows.append(window)
        window.layoutIfNeeded()
    }
    private func allViews(_ root: UIView) -> [UIView] { [root] + root.subviews.flatMap(allViews) }

    func testAllFoxPicturesAreInTheAssetCatalog() {
        for name in ["hintfoxIdle", "hintfoxBlink", "hintfoxThinking", "hintfoxTalking"] {
            XCTAssertNotNil(ChatHintFoxView.image(name), name)
        }
    }

    func testHintFoxIsTheFoxAndAgataIsTheOrb() throws {
        let header = ChatAgataHeaderControl()
        try host(header)
        XCTAssertFalse(header.orbHost.view.isHidden, "Agata: orb")
        XCTAssertTrue(header.foxView.isHidden)
        XCTAssertEqual(header.caption.text, "Agata")

        header.setPersona(.hintFox)
        header.superview?.layoutIfNeeded()
        XCTAssertTrue(header.orbHost.view.isHidden, "HintFox: no orb")
        XCTAssertFalse(header.foxView.isHidden)
        XCTAssertEqual(header.caption.text, "HintFox")
        XCTAssertEqual(header.foxView.bounds.height, 80, accuracy: 0.5)
        XCTAssertEqual(header.foxView.imageView.bounds.height, 80, accuracy: 0.5)
        XCTAssertGreaterThan(header.foxView.bounds.width, 0)
        XCTAssertEqual(header.foxView.displayedImageName, "hintfoxIdle")
        XCTAssertNotNil(header.foxView.imageView.image)
        // No circle and no background: everything in the fox is clear, no corner radius or border.
        for view in allViews(header.foxView) {
            XCTAssertTrue(view.backgroundColor == nil || view.backgroundColor == .clear, "\(view)")
            XCTAssertEqual(view.layer.cornerRadius, 0)
            XCTAssertEqual(view.layer.borderWidth, 0)
            XCTAssertNil(view.layer.mask)
        }
        // Caption sits under the fox.
        XCTAssertGreaterThanOrEqual(header.caption.frame.minY, header.foxView.frame.maxY - 0.5)

        header.setPersona(.agata)
        XCTAssertFalse(header.orbHost.view.isHidden)
        XCTAssertTrue(header.foxView.isHidden)
        XCTAssertFalse(header.foxView.isAnimating, "Hidden fox does not animate")
    }

    func testStatesMapToPictures() throws {
        let header = ChatAgataHeaderControl()
        header.foxView.reduceMotion = { true }
        try host(header)
        header.setPersona(.hintFox)
        header.isEnabled = true
        XCTAssertEqual(header.foxView.state, .idle)
        header.setActive(true) // Connecting: thinking.
        XCTAssertEqual(header.foxView.displayedImageName, "hintfoxThinking")
        header.setVoiceState(.listening, level: 0.3)
        XCTAssertEqual(header.foxView.displayedImageName, "hintfoxIdle")
        header.setVoiceState(.speaking, level: 0.5)
        XCTAssertEqual(header.foxView.displayedImageName, "hintfoxTalking")
        header.setVoiceState(.thinking, level: 0)
        XCTAssertEqual(header.foxView.displayedImageName, "hintfoxThinking")
        header.setActive(false)
        XCTAssertEqual(header.foxView.displayedImageName, "hintfoxIdle")
        // 010: HintFox without hintFoxVoice — waiting picture, but never translucent.
        header.voiceAvailable = false
        XCTAssertEqual(header.foxView.state, .idle)
        XCTAssertEqual(header.alpha, 1, accuracy: 0.001)
        header.isEnabled = false
        XCTAssertEqual(header.alpha, 1, accuracy: 0.001)
        header.isHighlighted = true
        XCTAssertEqual(header.foxView.alpha, 1, accuracy: 0.001, "pressed fox stays opaque")
        header.isHighlighted = false
        XCTAssertEqual(ChatHintFoxView.stateFadeDuration, 0.2, accuracy: 0.0001)
    }

    func testCalmMotionRunsAndBlinks() throws {
        let fox = ChatHintFoxView()
        fox.reduceMotion = { false }
        fox.appActive = { true }
        try host(fox)
        XCTAssertTrue(fox.isAnimating)
        // 010: blink only — no sway (rotation), no breathing (scale), nothing translucent.
        assertStill(fox)
        XCTAssertTrue(fox.blinkScheduled)
        XCTAssertEqual(ChatHintFoxView.blinkInterval.lowerBound, 3)
        XCTAssertEqual(ChatHintFoxView.blinkInterval.upperBound, 6)
        XCTAssertEqual(ChatHintFoxView.blinkDuration, 0.12, accuracy: 0.0001)

        fox.blinkFired()
        XCTAssertTrue(fox.isBlinking)
        XCTAssertEqual(fox.displayedImageName, "hintfoxBlink")
        let back = expectation(description: "blink ends after 120 ms")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { back.fulfill() }
        wait(for: [back], timeout: 2)
        XCTAssertFalse(fox.isBlinking)
        XCTAssertEqual(fox.displayedImageName, "hintfoxIdle")
        XCTAssertTrue(fox.blinkScheduled, "Next blink is planned")

        fox.setState(.talking) // No blinking while talking.
        XCTAssertFalse(fox.blinkScheduled)
        XCTAssertEqual(fox.displayedImageName, "hintfoxTalking")
        fox.setState(.thinking)
        XCTAssertEqual(fox.displayedImageName, "hintfoxThinking")
        fox.setState(.idle)
        XCTAssertEqual(fox.displayedImageName, "hintfoxIdle")
        XCTAssertTrue(fox.blinkScheduled, "Blinking resumes when waiting again")
        fox.removeFromSuperview()
        XCTAssertFalse(fox.isAnimating)
        XCTAssertFalse(fox.blinkScheduled)
    }

    /// 010: no rotation, no scale, no sway/breath layer animation, and alpha 1 throughout.
    private func assertStill(_ fox: ChatHintFoxView, file: StaticString = #filePath, line: UInt = #line) {
        for view in allViews(fox) {
            XCTAssertEqual(view.alpha, 1, accuracy: 0.0001, "\(view)", file: file, line: line)
            XCTAssertFalse(view.isHidden && view !== fox, file: file, line: line)
            XCTAssertTrue(CATransform3DIsIdentity(view.layer.transform), "\(view)", file: file, line: line)
            XCTAssertTrue(view.transform.isIdentity, file: file, line: line)
            for key in view.layer.animationKeys() ?? [] {
                let animation = view.layer.animation(forKey: key)
                let path = (animation as? CAPropertyAnimation)?.keyPath ?? ""
                XCTAssertFalse(path.hasPrefix("transform") || path == "opacity",
                               "unexpected \(path) on \(view)", file: file, line: line)
            }
        }
    }

    func testFoxHasNoSwayBreathingOrTranslucencyInAnyState() throws {
        let fox = ChatHintFoxView()
        fox.reduceMotion = { false }
        fox.appActive = { true }
        try host(fox)
        for state in [ChatHintFoxView.State.idle, .thinking, .talking, .idle] {
            fox.setState(state)
            assertStill(fox)
        }
        fox.blinkFired()
        XCTAssertTrue(fox.isBlinking)
        assertStill(fox)
        // In the header: always opaque, enabled or not, available or not.
        let header = ChatAgataHeaderControl()
        try host(header)
        header.setPersona(.hintFox)
        for (enabled, available) in [(true, true), (true, false), (false, false)] {
            header.isEnabled = enabled
            header.voiceAvailable = available
            XCTAssertEqual(header.alpha, 1, accuracy: 0.0001)
            assertStill(header.foxView)
        }
    }

    func testReduceMotionDisablesAnimation() throws {
        let fox = ChatHintFoxView()
        fox.reduceMotion = { true }
        fox.appActive = { true }
        try host(fox)
        XCTAssertFalse(fox.isAnimating)
        XCTAssertFalse(fox.blinkScheduled)
        XCTAssertNil(fox.layer.animationKeys())
        XCTAssertNil(fox.imageView.layer.animationKeys())
        fox.setState(.thinking) // Instant switch, no cross-fade.
        XCTAssertEqual(fox.displayedImageName, "hintfoxThinking")
        XCTAssertNil(fox.imageView.layer.animationKeys())
        fox.blinkFired()
        XCTAssertFalse(fox.isBlinking)

        // Turning Reduce Motion on stops a running fox.
        let moving = ChatHintFoxView()
        var reduce = false
        moving.reduceMotion = { reduce }
        moving.appActive = { true }
        try host(moving)
        XCTAssertTrue(moving.isAnimating)
        reduce = true
        NotificationCenter.default.post(name: UIAccessibility.reduceMotionStatusDidChangeNotification, object: nil)
        XCTAssertFalse(moving.isAnimating)
        XCTAssertFalse(moving.blinkScheduled)
        XCTAssertNil(moving.layer.animationKeys())
        XCTAssertNil(moving.imageView.layer.animationKeys())
        moving.blinkFired()
        XCTAssertFalse(moving.isBlinking, "Reduce Motion: no blink")
        XCTAssertEqual(moving.displayedImageName, "hintfoxIdle")
    }

    func testInactiveAppStopsMotion() throws {
        let fox = ChatHintFoxView()
        fox.reduceMotion = { false }
        fox.appActive = { false }
        try host(fox)
        XCTAssertFalse(fox.isAnimating)
        XCTAssertFalse(fox.blinkScheduled)
    }
}
