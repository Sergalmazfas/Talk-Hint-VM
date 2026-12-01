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
        header.isEnabled = false // 007: HintFox without hintFoxVoice — inactive, waiting picture.
        XCTAssertEqual(header.foxView.state, .idle)
        XCTAssertEqual(header.alpha, 0.45, accuracy: 0.001)
        XCTAssertEqual(ChatHintFoxView.stateFadeDuration, 0.2, accuracy: 0.0001)
    }

    func testCalmMotionRunsAndBlinks() throws {
        let fox = ChatHintFoxView()
        fox.reduceMotion = { false }
        fox.appActive = { true }
        try host(fox)
        XCTAssertTrue(fox.isAnimating)
        let sway = try XCTUnwrap(fox.swayView.layer.animation(forKey: ChatHintFoxView.swayKey) as? CAKeyframeAnimation)
        XCTAssertEqual(sway.duration, 4, accuracy: 0.001)
        let angles = (sway.values ?? []).compactMap { ($0 as? NSNumber)?.doubleValue }
        XCTAssertEqual(angles.count, 5)
        XCTAssertEqual(angles.max() ?? 0, 3 * .pi / 180, accuracy: 0.0001)
        XCTAssertEqual(angles.min() ?? 0, -3 * .pi / 180, accuracy: 0.0001)
        let breath = try XCTUnwrap(fox.imageView.layer.animation(forKey: ChatHintFoxView.breathKey) as? CABasicAnimation)
        XCTAssertEqual((breath.fromValue as? NSNumber)?.doubleValue ?? 0, 1.0, accuracy: 0.0001)
        XCTAssertEqual((breath.toValue as? NSNumber)?.doubleValue ?? 0, 1.02, accuracy: 0.0001)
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
        fox.removeFromSuperview()
        XCTAssertFalse(fox.isAnimating)
        XCTAssertNil(fox.swayView.layer.animation(forKey: ChatHintFoxView.swayKey))
    }

    func testReduceMotionDisablesAnimation() throws {
        let fox = ChatHintFoxView()
        fox.reduceMotion = { true }
        fox.appActive = { true }
        try host(fox)
        XCTAssertFalse(fox.isAnimating)
        XCTAssertFalse(fox.blinkScheduled)
        XCTAssertNil(fox.swayView.layer.animationKeys())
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
        XCTAssertNil(moving.swayView.layer.animationKeys())
        XCTAssertNil(moving.imageView.layer.animationKeys())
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
