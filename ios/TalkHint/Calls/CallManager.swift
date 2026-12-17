import Foundation
import UIKit
import CallKit
import AVFoundation
import TwilioVoice

/// Owns the CallKit provider and the Twilio Voice connection for iOS calls.
///
/// Flow (Path A — Engine sends the VoIP push, app connects outbound into a
/// Twilio conference):
///   1. VoIP push arrives -> `reportIncomingCall` shows the native call UI.
///   2. User answers -> `POST /api/call/accept {clientType:"ios"}` returns the
///      conference name, then `GET /api/token` returns a Twilio access token,
///      then `TwilioVoiceSDK.connect(params: ["conferenceRoom": ...])` joins.
///   3. User declines -> `POST /api/call/reject`.
@MainActor
final class CallManager: NSObject {
    static let outgoingCallStateDidChange = Notification.Name("CallManager.outgoingCallStateDidChange")

    enum OutgoingCallState: String {
        case connecting
        case connected
        case failed
        case ended
    }
    static let shared = CallManager()

    /// Testable without creating a CallKit provider or opening the call screen.
    /// An old terminal callback must not erase a newer call's goal.
    @MainActor
    struct GoalLifetime {
        private(set) var callID: UUID?
        private let clear: @MainActor () -> Void
        init(clear: @escaping @MainActor () -> Void = { SessionStore.shared.callGoal = "" }) {
            self.clear = clear
        }
        mutating func begin(_ uuid: UUID, isOutgoing: Bool) {
            guard isOutgoing else { return }
            callID = uuid
        }
        mutating func finish(_ uuid: UUID) {
            guard callID == uuid else { return }
            callID = nil
            clear()
        }
        mutating func reset() {
            // A provider reset with only incoming calls must preserve unused PREP.
            guard callID != nil else { return }
            callID = nil
            clear()
        }
    }
    private var goalLifetime = GoalLifetime()

    private let provider: CXProvider
    private let callController = CXCallController()
    private let standardAudioDevice = DefaultAudioDevice()
    // Only Copilot needs custom capture, private gates and playback injection.
    private lazy var audioDevice = CopilotAudioDevice()
    private lazy var audioRouter = CallAudioDeviceRouter(
        install: { [weak self] device in
            guard let self else { return }
            switch device {
            case .standard: TwilioVoiceSDK.audioDevice = self.standardAudioDevice
            case .copilot: TwilioVoiceSDK.audioDevice = self.audioDevice
            }
        },
        enableStandard: { [weak self] in self?.standardAudioDevice.isEnabled = $0 },
        enableCopilot: { [weak self] in self?.audioDevice.isEnabled = $0 },
        prepareCopilot: { [weak self] in self?.audioDevice.prepareForNewCall() }
    )

    /// How a call is being assisted. Structural placeholder (task #274): ALL
    /// calls — whether started from the Hint tab or, in a future stage, from
    /// the Translator tab — share this one session/history entity. Translator
    /// must never grow a separate, isolated call history; stage 2 will set
    /// `.translator` on sessions started from the Translator screen.
    enum CallMode: String {
        case hint
        case translator
        case copilot
    }
    nonisolated static let copilotAvailable = false

    private struct CallSession {
        let uuid: UUID
        var mode: CallMode = .hint
        let callSid: String?      // nil for outgoing calls (Twilio assigns the SID)
        let remoteLabel: String
        var twilioCall: Call?
        var answered: Bool
        let isOutgoing: Bool
        let translatorVoice: TranslatorVoicePreference
        let translatorPlayback: TranslatorPlaybackPreference
        let voiceProvider: VoiceProviderPreference
        var hintGoal = ""
    }

    private var sessions: [UUID: CallSession] = [:]
    private var answerActions: [UUID: CXAnswerCallAction] = [:]
    private var inCallScreen: InCallViewController?
    private var translatorScreen: TranslatorViewController?
    private var copilotCoordinator: CopilotCallCoordinator?
    // Keep the Twilio Call alive until its terminal delegate callback. If the
    // session releases its last reference immediately after disconnect(), the
    // SDK can deallocate on the main thread while its media thread is stopping.
    private var disconnectingCalls: [UUID: Call] = [:]

    /// A monitor must not activate/deactivate the shared session under CallKit.
    var hasPhoneAudioSession: Bool {
        !sessions.isEmpty || !disconnectingCalls.isEmpty
    }

    private override init() {
        let config = CXProviderConfiguration()
        config.supportsVideo = false
        config.maximumCallGroups = 1
        config.maximumCallsPerCallGroup = 1
        config.supportedHandleTypes = [.generic, .phoneNumber]
        provider = CXProvider(configuration: config)

        super.init()

        provider.setDelegate(self, queue: nil)
        // Let CallKit own the audio session lifecycle.
        prepareAudioDevice(for: .hint)
    }

    private func prepareAudioDevice(for mode: CallMode) {
        audioRouter.prepare(copilot: mode == .copilot,
                            hasSessions: !sessions.isEmpty,
                            hasDisconnectingCalls: !disconnectingCalls.isEmpty)
    }

    /// Must be called from the PushKit `didReceiveIncomingPush` handler. iOS 13+
    /// requires a call to be reported for every received VoIP push, and the
    /// PushKit completion handler must run only after `reportNewIncomingCall`.
    func reportIncomingCall(callSid: String, fromNumber: String, completion: @escaping () -> Void) {
        ChatAudioOwnership.shared.interruptPlayback()
        let uuid = UUID()
        // The ringing tab is the explicit incoming-mode selection. Do not
        // turn every incoming call into Copilot.
        let selectedMode: CallMode = Self.selectedIncomingMode()
        prepareAudioDevice(for: selectedMode)
        sessions[uuid] = CallSession(uuid: uuid, mode: selectedMode, callSid: callSid,
                                      remoteLabel: fromNumber, twilioCall: nil, answered: false,
                                      isOutgoing: false, translatorVoice: .female,
                                      translatorPlayback: .voice,
                                      voiceProvider: SessionStore.shared.voiceProvider)
        goalLifetime.begin(uuid, isOutgoing: false)

        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: fromNumber)
        update.localizedCallerName = fromNumber
        update.hasVideo = false
        update.supportsDTMF = false
        update.supportsHolding = false
        update.supportsGrouping = false
        update.supportsUngrouping = false

        provider.reportNewIncomingCall(with: uuid, update: update) { [weak self] error in
            Task { @MainActor in
                if error != nil {
                    self?.endSession(uuid)
                }
                completion()
            }
        }
    }

    /// Reports and immediately ends a placeholder call. Used when a VoIP push is
    /// malformed or arrives while logged out — iOS still requires a reported call.
    func reportAndImmediatelyEnd(completion: @escaping () -> Void) {
        let uuid = UUID()
        let update = CXCallUpdate()
        update.remoteHandle = CXHandle(type: .generic, value: "TalkHint")
        provider.reportNewIncomingCall(with: uuid, update: update) { [weak self] _ in
            Task { @MainActor in
                self?.provider.reportCall(with: uuid, endedAt: Date(), reason: .failed)
                completion()
            }
        }
    }

    /// Places an outbound call to a typed phone number, reusing the existing
    /// Twilio token + TwiML voice flow — no second calling path.
    ///
    /// Flow (client-initiated, mirrors the incoming path):
    ///   1. `CXStartCallAction` shows the native outgoing-call UI.
    ///   2. `GET /api/token` returns a Twilio access token, then
    ///      `TwilioVoiceSDK.connect(params: ["To": number])` dials. The backend
    ///      `/twilio/voice` handler dials the number with the user's caller ID,
    ///      starts the transcription media stream and registers this user as the
    ///      call owner so the `/ui` hint feed is routed back to them.
    ///   3. On connect the live assistant screen opens (`presentInCallScreen`).
    ///
    /// `number` must be E.164 (leading "+"), which the backend requires to route
    /// the outbound dial.
    @discardableResult
    func startOutgoingCall(to number: String, mode: CallMode) -> UUID {
        let uuid = UUID()
        guard mode != .copilot || Self.copilotAvailable else {
            postOutgoingCallState(.failed, uuid: uuid)
            return uuid
        }
        ChatAudioOwnership.shared.interruptPlayback()
        prepareAudioDevice(for: mode)
        // Snapshot before CallKit/Twilio starts. Later Settings changes apply
        // to the next call, including owner clone speech in Copilot.
        let translatorVoice = SessionStore.shared.translatorVoice
        let translatorPlayback = SessionStore.shared.translatorPlayback
        let voiceProvider = SessionStore.shared.voiceProvider
        sessions[uuid] = CallSession(uuid: uuid, mode: mode, callSid: nil, remoteLabel: number,
                                     twilioCall: nil, answered: false, isOutgoing: true,
                                      translatorVoice: translatorVoice,
                                      translatorPlayback: translatorPlayback,
                                      voiceProvider: voiceProvider)
        // 027: a chosen plan bound to another number (and a goal that came only from it)
        // never travels with this To; an independent goal stays.
        if mode == .hint { SessionStore.shared.releaseChosenHintPlan(unlessBoundTo: number) }
        sessions[uuid]?.hintGoal = mode == .hint ? SessionStore.shared.callGoal : ""
        goalLifetime.begin(uuid, isOutgoing: true)

        let handle = CXHandle(type: .phoneNumber, value: number)
        let startAction = CXStartCallAction(call: uuid, handle: handle)
        let transaction = CXTransaction(action: startAction)
        postOutgoingCallState(.connecting, uuid: uuid)
        callController.request(transaction) { [weak self] error in
            guard let error = error else { return }
            print("[CallManager] startOutgoingCall request failed: \(error.localizedDescription)")
            Task { @MainActor in
                self?.endSession(uuid)
                self?.postOutgoingCallState(.failed, uuid: uuid)
            }
        }
        return uuid
    }

    private func postOutgoingCallState(_ state: OutgoingCallState, uuid: UUID) {
        // Clear before synchronous observers can offer/redial the next number.
        if state == .failed || state == .ended { goalLifetime.finish(uuid) }
        NotificationCenter.default.post(
            name: Self.outgoingCallStateDidChange,
            object: self,
            userInfo: ["uuid": uuid, "state": state.rawValue])
    }

    /// Kept as a pure seam so mode tagging is covered without initiating a
    /// CallKit transaction.
    static func connectParameters(to number: String, mode: CallMode,
                                  translatorVoice: TranslatorVoicePreference = .female,
                                  translatorPlayback: TranslatorPlaybackPreference = .voice,
                                  voiceProvider: VoiceProviderPreference = .elevenlabs) -> [String: String] {
        switch mode {
        case .hint:
            return ["To": number]
        case .translator:
            // `To` preserves the Twilio Voice SDK dial contract, while the
            // bridge explicitly consumes GuestTo and TranslatorMode.
            return [
                "To": number,
                "GuestTo": number,
                "TranslatorMode": "ru_en",
                "TranslatorVoice": translatorVoice.rawValue,
                "TranslatorPlayback": translatorPlayback.rawValue,
                "TranslatorProvider": voiceProvider.rawValue,
            ]
        case .copilot:
            return ["To": number, "CopilotMode": "v1"]
        }
    }

    /// Ends the currently active call by requesting a `CXEndCallAction` through
    /// CallKit, so the existing `CXEndCallAction` handler runs and the audio
    /// session / Twilio leg are released correctly. Called by the in-call
    /// assistant screen's End Call button — never tear down the screen directly.
    func endCall() {
        // Prefer a connected call; fall back to any tracked session.
        let uuid = sessions.first(where: { $0.value.twilioCall != nil })?.key
            ?? sessions.keys.first
        guard let callUUID = uuid else { return }
        // Cancel intent immediately, including while preflight/token is pending.
        goalLifetime.finish(callUUID)

        let endAction = CXEndCallAction(call: callUUID)
        let transaction = CXTransaction(action: endAction)
        callController.request(transaction) { error in
            if let error = error {
                print("[CallManager] endCall request failed: \(error.localizedDescription)")
            }
        }
    }

    private func endSession(_ uuid: UUID) {
        let removed = sessions.removeValue(forKey: uuid)
        goalLifetime.finish(uuid)
        answerActions[uuid] = nil
        if removed != nil && sessions.isEmpty { tearDownInCallScreen() }
    }

    // MARK: - Mute

    /// The active Twilio call, if any (prefers a connected leg).
    private var activeCall: Call? {
        sessions.first(where: { $0.value.twilioCall != nil })?.value.twilioCall
    }

    /// The UUID of the active (connected) call, used to drive CallKit mute
    /// transactions. Falls back to any tracked session.
    private var activeCallUUID: UUID? {
        sessions.first(where: { $0.value.twilioCall != nil })?.key ?? sessions.keys.first
    }

    /// Whether the active call's microphone is currently muted. Returns false
    /// when there is no active call.
    var isMuted: Bool {
        activeCall?.isMuted ?? false
    }

    /// Requests the active call be (un)muted through CallKit so the native call
    /// UI stays the single source of truth. The Twilio leg is muted in the
    /// `CXSetMutedCallAction` handler, which then refreshes the in-call screen.
    /// No-op when there is no active call.
    func setMuted(_ muted: Bool) {
        guard let uuid = activeCallUUID else { return }
        let action = CXSetMutedCallAction(call: uuid, muted: muted)
        let transaction = CXTransaction(action: action)
        callController.request(transaction) { error in
            if let error = error {
                print("[CallManager] setMuted request failed: \(error.localizedDescription)")
            }
        }
    }

    /// Toggles the active call's microphone via CallKit. No-op when there is no
    /// active call.
    func toggleMute() {
        setMuted(!isMuted)
    }

    /// Outbound Hint uses a direct Dial bridge. Incoming Hint and the other
    /// modes use conference/private-audio paths, not a verified DTMF relay.
    private func sendHintDigits(_ digits: String, for uuid: UUID) -> Bool {
        guard let session = sessions[uuid], session.mode == .hint, session.isOutgoing,
              let call = session.twilioCall else { return false }
        return HintDtmf.send(digits, connected: call.state == .connected) {
            call.sendDigits($0)
        }
    }

    /// Routes the active CallKit call through the built-in speaker or receiver.
    /// This deliberately belongs here rather than a translator-specific audio
    /// engine: Twilio/CallKit remains the only owner of phone-call audio.
    func setSpeakerEnabled(_ enabled: Bool) {
        do {
            try AVAudioSession.sharedInstance().overrideOutputAudioPort(enabled ? .speaker : .none)
        } catch {
            print("[CallManager] set speaker failed: \(error.localizedDescription)")
        }
    }

    // MARK: - In-call assistant screen

    /// Presents the live transcript/hint screen once a call connects.
    private func presentInCallScreen(for uuid: UUID, twilioCallSid: String? = nil) {
        guard inCallScreen == nil, translatorScreen == nil, let session = sessions[uuid] else { return }
        guard let top = Self.topViewController() else { return }
        if session.mode == .translator {
            // 036: the guest is on the server bridge's outbound leg, so DTMF is
            // injected server-side; `call.sendDigits` is never used here.
            let screen = TranslatorViewController(
                callerName: session.remoteLabel,
                callSid: session.callSid ?? twilioCallSid,
                isCallConnected: { [weak self] in
                    self?.sessions[uuid]?.twilioCall?.state == .connected
                },
                dtmfSend: { digits, callSid in
                    try await APIClient.shared.sendTranslatorDtmf(digits: digits, callSid: callSid)
                },
                passthroughSend: { on, callSid in
                    try await APIClient.shared.setTranslatorPassthrough(on: on, callSid: callSid)
                },
                speakDigitsSend: { digits, callSid in
                    try await APIClient.shared.speakTranslatorDigits(digits: digits, callSid: callSid)
                })
            translatorScreen = screen
            top.present(screen, animated: true)
            return
        }
        if session.mode == .copilot {
            guard let callSid = sessions[uuid]?.callSid ?? twilioCallSid else { return }
            let coordinator = CopilotCallCoordinator(callSid: callSid, device: audioDevice,
                                                      voiceProvider: session.voiceProvider)
            copilotCoordinator = coordinator
            coordinator.present(callerName: session.remoteLabel, from: top,
                                onMute: { [weak self] in self?.toggleMute() },
                                onSpeaker: { [weak self] enabled in self?.setSpeakerEnabled(enabled) },
                                onEnd: { [weak self] in self?.endCall() })
            return
        }
        let screen = InCallViewController(callerName: session.remoteLabel,
                                          callSid: session.callSid ?? twilioCallSid,
                                          dtmfSender: session.isOutgoing ? { [weak self] digits in
                                              self?.sendHintDigits(digits, for: uuid) ?? false
                                          } : nil, usesPreparedGoal: session.isOutgoing)
        inCallScreen = screen
        top.present(screen, animated: true)
    }

    /// Closes the live assistant screen when the call ends.
    private func tearDownInCallScreen() {
        if let screen = inCallScreen {
            inCallScreen = nil
            screen.teardown()
        }
        if let screen = translatorScreen {
            translatorScreen = nil
            screen.teardown()
        }
        copilotCoordinator?.stop()
        copilotCoordinator = nil
    }

    private static func topViewController() -> UIViewController? {
        let scene = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .first { $0.activationState == .foregroundActive }
            ?? UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        guard var top = scene?.windows.first(where: { $0.isKeyWindow })?.rootViewController
            ?? scene?.windows.first?.rootViewController else { return nil }
        while let presented = top.presentedViewController {
            top = presented
        }
        return top
    }

    private static func selectedIncomingMode() -> CallMode {
        // Incoming calls never infer media/privacy mode from a tab position.
        return .hint
    }
}

// MARK: - CXProviderDelegate

extension CallManager: CXProviderDelegate {
    func providerDidReset(_ provider: CXProvider) {
        goalLifetime.reset()
        for session in sessions.values {
            if let call = session.twilioCall {
                disconnectingCalls[session.uuid] = call
                call.disconnect()
            }
            if session.isOutgoing {
                postOutgoingCallState(.failed, uuid: session.uuid)
            }
        }
        sessions.removeAll()
        answerActions.removeAll()
        // The SDK may still be finishing disconnect. Terminal callbacks release
        // these references even though CallKit has reset its own sessions.
        audioRouter.setEnabled(false)
        tearDownInCallScreen()
    }

    func provider(_ provider: CXProvider, timedOutPerforming action: CXAction) {
        guard action is CXStartCallAction || action is CXAnswerCallAction || action is CXEndCallAction,
              let callAction = action as? CXCallAction else { return }
        let uuid = callAction.callUUID
        if let call = sessions[uuid]?.twilioCall {
            disconnectingCalls[uuid] = call
            call.disconnect()
        }
        if sessions[uuid]?.isOutgoing == true {
            postOutgoingCallState(.failed, uuid: uuid)
        }
        provider.reportCall(with: uuid, endedAt: Date(), reason: .failed)
        endSession(uuid)
    }

    func provider(_ provider: CXProvider, perform action: CXStartCallAction) {
        guard var session = sessions[action.callUUID], session.isOutgoing else {
            goalLifetime.finish(action.callUUID)
            action.fail()
            return
        }
        let update = CXCallUpdate()
        update.supportsDTMF = session.mode == .hint
        provider.reportCall(with: action.callUUID, updated: update)

        // CallKit will activate the audio session; keep it disabled until then.
        audioRouter.setEnabled(false)
        let uuid = action.callUUID
        let number = session.remoteLabel

        provider.reportOutgoingCall(with: uuid, startedConnectingAt: Date())

        Task { @MainActor in
            do {
                // Prepare before Twilio connects; never substitute a stale/unrelated plan.
                var hintPreparation: HintCallPreparation?
                if session.mode == .hint {
                    let goal = session.hintGoal
                    let cached = SessionStore.shared.peekHintOpening().flatMap { $0.goal == goal ? $0 : nil }
                    // 025: the plan the owner chose is held until exactly this ordinary tap.
                    let chosen = SessionStore.shared.peekChosenHintPlan().flatMap { $0.goal == goal ? $0 : nil }
                    // Optional preflight must never enter the call-failed path.
                    hintPreparation = await APIClient.shared.prepareHintCall(number: number, goal: goal,
                        localOpening: cached.map { .init(phraseEn: $0.english, translation: $0.translation) },
                        chosen: chosen)
                }
                let accessToken = try await APIClient.shared.fetchTwilioAccessToken()

                // The call may have been canceled (CXEndCallAction) while we
                // awaited the token. If so, the session is gone — abort instead
                // of resurrecting it / connecting a ghost Twilio call. Safe
                // because @MainActor means no interleaving past this point.
                guard self.sessions[uuid] != nil, self.goalLifetime.callID == uuid else {
                    action.fail()
                    self.endSession(uuid)
                    return
                }

                if let preparation = hintPreparation {
                    SessionStore.shared.callGoal = preparation.goal
                    SessionStore.shared.stageHintOpening(english: preparation.opening.phraseEn,
                        translation: preparation.opening.translation, goal: preparation.goal)
                }
                let connectOptions = ConnectOptions(accessToken: accessToken) { builder in
                    var params = Self.connectParameters(to: number, mode: session.mode,
                                                            translatorVoice: session.translatorVoice,
                                                            translatorPlayback: session.translatorPlayback,
                                                            voiceProvider: session.voiceProvider)
                    if let preparation = hintPreparation {
                        params.merge(preparation.parameters) { _, selected in selected }
                    }
                    builder.params = params
                    builder.uuid = uuid
                }
                let call = TwilioVoiceSDK.connect(options: connectOptions, delegate: self)

                session.twilioCall = call
                session.answered = true
                self.sessions[uuid] = session
                action.fulfill()
                // callDidConnect reports the connected time and opens the screen.
            } catch {
                action.fail()
                self.provider.reportCall(with: uuid, endedAt: Date(), reason: .failed)
                self.postOutgoingCallState(.failed, uuid: uuid)
                self.endSession(uuid)
            }
        }
    }

    func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
        guard var session = sessions[action.callUUID] else {
            goalLifetime.finish(action.callUUID)
            action.fail()
            return
        }

        // CallKit will activate the audio session; keep it disabled until then.
        audioRouter.setEnabled(false)
        answerActions[action.callUUID] = action

        guard let callSid = session.callSid else {
            // Incoming calls always carry a callSid; bail safely if missing.
            answerActions[action.callUUID] = nil
            action.fail()
            endSession(action.callUUID)
            return
        }
        let uuid = action.callUUID

        Task { @MainActor in
            do {
                let conference = try await APIClient.shared.acceptCall(
                    callSid: callSid, copilot: session.mode == .copilot)
                let accessToken = try await APIClient.shared.fetchTwilioAccessToken()

                let connectOptions = ConnectOptions(accessToken: accessToken) { builder in
                    builder.params = session.mode == .copilot
                        ? ["conferenceRoom": conference, "CopilotMode": "v1"]
                        : ["conferenceRoom": conference]
                    builder.uuid = uuid
                }
                let call = TwilioVoiceSDK.connect(options: connectOptions, delegate: self)

                session.twilioCall = call
                session.answered = true
                self.sessions[uuid] = session
                // action.fulfill() is called from callDidConnect.
            } catch {
                self.answerActions[uuid] = nil
                action.fail()
                self.provider.reportCall(with: uuid, endedAt: Date(), reason: .failed)
                self.endSession(uuid)
            }
        }
    }

    func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
        guard let session = sessions[action.callUUID] else {
            goalLifetime.finish(action.callUUID)
            action.fulfill()
            return
        }

        if let call = session.twilioCall {
            // Active call (incoming or outgoing) -> hang up the Twilio leg.
            disconnectingCalls[action.callUUID] = call
            call.disconnect()
        } else if !session.answered, !session.isOutgoing, let callSid = session.callSid {
            // User declined an incoming call before answering -> reject on the backend.
            Task { try? await APIClient.shared.rejectCall(callSid: callSid) }
        }

        if session.isOutgoing {
            postOutgoingCallState(.ended, uuid: action.callUUID)
        }
        endSession(action.callUUID)
        action.fulfill()
    }

    func provider(_ provider: CXProvider, perform action: CXSetMutedCallAction) {
        // Fires for both our own setMuted() requests and external mute changes
        // (native CallKit UI, accessory buttons). Apply to the Twilio leg and
        // refresh the in-call screen so its button never drifts from the call.
        sessions[action.callUUID]?.twilioCall?.isMuted = action.isMuted
        action.fulfill()
        inCallScreen?.refreshMuteButton()
        translatorScreen?.refreshMuteButton()
    }

    func provider(_ provider: CXProvider, perform action: CXPlayDTMFCallAction) {
        guard action.type == .singleTone,
              sendHintDigits(action.digits, for: action.callUUID) else {
            action.fail()
            return
        }
        action.fulfill()
    }

    func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
        ChatAudioOwnership.shared.interruptPlayback()
        audioRouter.setEnabled(true)
    }

    func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
        audioRouter.setEnabled(false)
    }
}

// MARK: - Twilio CallDelegate

extension CallManager: CallDelegate {
    func callDidConnect(call: Call) {
        guard let uuid = call.uuid else { return }
        answerActions[uuid]?.fulfill()
        answerActions[uuid] = nil
        if sessions[uuid]?.isOutgoing == true {
            provider.reportOutgoingCall(with: uuid, connectedAt: Date())
            postOutgoingCallState(.connected, uuid: uuid)
        }
        presentInCallScreen(for: uuid, twilioCallSid: call.sid)
    }

    func callDidFailToConnect(call: Call, error: Error) {
        guard let uuid = call.uuid else { return }
        disconnectingCalls.removeValue(forKey: uuid)
        answerActions[uuid]?.fail()
        answerActions[uuid] = nil
        provider.reportCall(with: uuid, endedAt: Date(), reason: .failed)
        if sessions[uuid]?.isOutgoing == true {
            postOutgoingCallState(.failed, uuid: uuid)
        }
        endSession(uuid)
    }

    func callDidDisconnect(call: Call, error: Error?) {
        guard let uuid = call.uuid else { return }
        disconnectingCalls.removeValue(forKey: uuid)
        let reason: CXCallEndedReason = (error == nil) ? .remoteEnded : .failed
        provider.reportCall(with: uuid, endedAt: Date(), reason: reason)
        if sessions[uuid]?.isOutgoing == true {
            postOutgoingCallState(error == nil ? .ended : .failed, uuid: uuid)
        }
        endSession(uuid)
    }
}
