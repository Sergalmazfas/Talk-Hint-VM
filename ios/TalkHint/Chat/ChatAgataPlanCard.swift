import UIKit

/// Scrollable stored plan; the launch button belongs to the controller, not this view.
@MainActor
final class ChatAgataPlanCard: UITextView {
    init() {
        super.init(frame: .zero, textContainer: nil)
        isEditable = false
        isSelectable = true
        isHidden = true
        font = .preferredFont(forTextStyle: .subheadline)
        adjustsFontForContentSizeCategory = true
        backgroundColor = .secondarySystemBackground
        layer.cornerRadius = 14
        textContainerInset = UIEdgeInsets(top: 12, left: 12, bottom: 12, right: 12)
        accessibilityIdentifier = "chat-agata-plan"
        // Do not make detected phone/email links an alternate launch path.
        dataDetectorTypes = []
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    func show(_ message: ChatMessage?) {
        guard let action = message?.action,
              let data = try? JSONEncoder().encode(action.plan),
              let json = String(data: data, encoding: .utf8) else {
            text = nil; isHidden = true; return
        }
        let executor = NSLocalizedString(action.plan.executor == "hint" ? "chat.plan.saveHint" : "secretary.start_call", comment: "")
        text = executor + "\n\n" + ChatPlanPresentation.instruction("Owner-approved call plan.\n" + json)
        if let voicemail = action.plan.voicemail {
            text += "\n\n" + NSLocalizedString("chat.plan.voicemail", comment: "") + ": " +
                NSLocalizedString("chat.plan.voicemail.\(voicemail)", comment: "")
        }
        isHidden = false
    }
}
