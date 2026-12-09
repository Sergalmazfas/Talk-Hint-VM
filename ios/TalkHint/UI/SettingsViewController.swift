import UIKit

/// Settings — the simplified "Personal" configuration screen:
///
///   Language  → hint language picker
///   Live Call → Live Hints / Translation toggles
///   Phone     → the user's TalkHint number (opens number management)
///   Account   → account details / logout
///
/// Personal/work context lives in this app. AI answering and forwarding are
/// still deliberately not enabled by profile setup.
///
/// Persistence:
///   - Live-call toggles -> `GET`/`POST` call feature settings API.
///   - Hint language is stored locally (`SessionStore`) and sent to the live
///     assistant over the `/ui` socket on each call; the backend has no
///     language-update route, so it cannot be persisted server-side.
final class SettingsViewController: UITableViewController {

    private enum Section: Int, CaseIterable {
        case language
        case features
        case translator
        case secretary
        case phone
        case account
    }

    private enum FeatureRow: Int, CaseIterable {
        case liveHints
        case hintProvider
        case translation
    }

    private enum TranslatorRow: Int, CaseIterable {
        case voice
        case playback
        case provider
    }

    // Per-user live-call toggles, mirrored locally for instant display. Default ON
    // to match the backend; refreshed from the server on appear.
    private var liveHintsEnabled = true
    private var translationEnabled = true

    /// 018/019: "Hint engine: DeepHint / RealHint" (wire id `liveHint`). The
    /// displayed choice is always the last server-confirmed value; a pending or
    /// failed save never shows RealHint as enabled. DeepHint is the default.
    private(set) var hintProviderSettings: HintProviderSettings?
    private(set) var hintProviderLoadError: HintProviderError?
    private(set) var isSavingHintProvider = false

    /// The user's TalkHint number, shown in the Phone section once loaded.
    private var myNumber: String?
    private var workNumber: String?
    private var profilesLoaded = false
    private var profilesLoadFailed = false

    private let api: APIClient

    init(api: APIClient = .shared) {
        self.api = api
        super.init(style: .insetGrouped)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = NSLocalizedString("settings.title", comment: "")
        tableView.accessibilityIdentifier = "table-settings"
        tableView.rowHeight = UITableView.automaticDimension
        tableView.estimatedRowHeight = 72
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        loadFeatureSettings()
        Task { @MainActor in await loadHintProvider() }
        loadMyNumber()
    }

    /// Shared by `viewWillAppear` and hosted UIKit tests.
    func loadHintProvider() async {
        do {
            let settings = try await api.hintProviderSettings()
            hintProviderSettings = settings
            hintProviderLoadError = nil
            SessionStore.shared.confirmedHintLaunchPlan = settings.launchPlan
        } catch {
            let failure = HintProviderError.from(error)
            hintProviderLoadError = failure
            // Owner-only / Dev-only / old server: only legacy DeepHint here.
            if [.ownerOnly, .devOnly, .contractRequired, .signInRequired].contains(failure) {
                hintProviderSettings = nil
                SessionStore.shared.confirmedHintLaunchPlan = .legacyDeepHint
            }
        }
        reloadFeatures()
    }

    /// Plan after the server stored `provider` (200 only).
    private func plan(afterStoring provider: HintProvider) -> HintLaunchPlan {
        guard let settings = hintProviderSettings else { return .legacyDeepHint }
        if settings.isSharedContract {
            if provider == .liveHint { return HintLaunchPlan(provider: .liveHint, contractVersion: 2) }
            if provider == .katHint { return HintLaunchPlan(provider: .katHint, contractVersion: 2) }
            return settings.sharedHintAvailable ? HintLaunchPlan(provider: .deepHint, contractVersion: 2)
                                                : .legacyDeepHint
        }
        if provider == .liveHint, settings.isSupportedContract {
            return HintLaunchPlan(provider: .liveHint, contractVersion: 1)
        }
        return .legacyDeepHint
    }

    /// Shared by the segmented control and hosted UIKit tests.
    func applyHintProvider(_ provider: HintProvider) async {
        guard !isSavingHintProvider, provider != SessionStore.shared.confirmedHintProvider else {
            reloadFeatures(); return
        }
        if provider == .liveHint, hintProviderSettings?.canActivateLiveHint != true {
            reloadFeatures(); return
        }
        if provider == .katHint, hintProviderSettings?.canActivateKatHint != true {
            reloadFeatures(); return
        }
        isSavingHintProvider = true
        reloadFeatures()
        do {
            let contract = hintProviderSettings?.isSharedContract == true
                ? HintProviderSettings.sharedContractVersion : nil
            let stored = try await api.setHintProvider(provider, contractVersion: contract)
            SessionStore.shared.confirmedHintLaunchPlan = plan(afterStoring: stored)
            isSavingHintProvider = false
            reloadFeatures()
        } catch {
            let failure = HintProviderError.from(error)
            if [.validationFailed, .ownerOnly, .devOnly, .contractRequired].contains(failure) {
                // The server kept (or forces) DeepHint for this owner.
                SessionStore.shared.confirmedHintLaunchPlan = failure == .validationFailed
                    ? plan(afterStoring: .deepHint) : .legacyDeepHint
            }
            isSavingHintProvider = false
            reloadFeatures()
            if viewIfLoaded?.window != nil {
                showAlert(title: NSLocalizedString("settings.error.save", comment: ""),
                          message: failure.localizedMessage)
            }
        }
    }

    private func reloadFeatures() {
        guard isViewLoaded else { return }
        tableView.reloadSections(IndexSet(integer: Section.features.rawValue), with: .none)
    }

    private func hintProviderCell() -> UITableViewCell {
        let cell = UITableViewCell(style: .default, reuseIdentifier: nil)
        cell.selectionStyle = .none
        cell.textLabel?.text = NSLocalizedString("settings.hint_provider.title", comment: "")
        let confirmed = SessionStore.shared.confirmedHintProvider
        let control = UISegmentedControl(items: HintProvider.allCases.map(\.displayName))
        control.selectedSegmentIndex = Self.segmentIndex(for: confirmed)
        control.setEnabled(hintProviderSettings?.canActivateLiveHint == true || confirmed == .liveHint,
                           forSegmentAt: Self.segmentIndex(for: .liveHint))
        // 033: KatHint only when the v2 server offers it (or it is already confirmed).
        control.setEnabled(hintProviderSettings?.canActivateKatHint == true || confirmed == .katHint,
                           forSegmentAt: Self.segmentIndex(for: .katHint))
        control.isEnabled = !isSavingHintProvider
        control.accessibilityIdentifier = "segmented-hint-provider"
        control.addTarget(self, action: #selector(hintProviderChanged(_:)), for: .valueChanged)
        layoutSegmentedControl(control, in: cell)
        cell.accessibilityIdentifier = "cell-hint-provider"
        return cell
    }

    @objc private func hintProviderChanged(_ sender: UISegmentedControl) {
        let cases = HintProvider.allCases
        let requested: HintProvider = cases.indices.contains(sender.selectedSegmentIndex)
            ? cases[sender.selectedSegmentIndex] : .deepHint
        // Keep showing the confirmed value until the server accepts the change.
        sender.selectedSegmentIndex = Self.segmentIndex(for: SessionStore.shared.confirmedHintProvider)
        Task { @MainActor in await applyHintProvider(requested) }
    }

    /// Segment order: DeepHint, RealHint, KatHint (`HintProvider.allCases`).
    static func segmentIndex(for provider: HintProvider) -> Int {
        HintProvider.allCases.firstIndex(of: provider) ?? 0
    }

    /// Note under the Live call section explaining why LiveHint is unavailable.
    var hintProviderNote: String? {
        if let settings = hintProviderSettings {
            if settings.canActivateLiveHint || SessionStore.shared.confirmedHintProvider == .liveHint { return nil }
            if settings.isSharedContract {
                return NSLocalizedString("settings.hint_provider.realhint_unavailable", comment: "")
            }
            return settings.isSupportedContract
                ? NSLocalizedString("settings.hint_provider.unavailable", comment: "")
                : NSLocalizedString("settings.hint_provider.dev_only", comment: "")
        }
        if let error = hintProviderLoadError, [.ownerOnly, .devOnly, .contractRequired].contains(error) {
            return NSLocalizedString("settings.hint_provider.dev_only", comment: "")
        }
        return nil
    }

    private func loadFeatureSettings() {
        Task { @MainActor in
            if let settings = try? await api.callFeatureSettings() {
                liveHintsEnabled = settings.liveHintsEnabled
                translationEnabled = settings.translationEnabled
                tableView.reloadSections(IndexSet(integer: Section.features.rawValue), with: .none)
            }
        }
    }

    private func loadMyNumber() {
        Task { @MainActor in
            do {
                let profiles = try await api.callProfiles()
                myNumber = profiles.profile(.personal)?.numbers.first?.phoneNumber
                workNumber = profiles.profile(.work)?.numbers.first?.phoneNumber
                profilesLoaded = true
                profilesLoadFailed = false
            } catch {
                profilesLoadFailed = true
                if let numbers = try? await api.numbers() {
                    myNumber = numbers.first?.number
                }
            }
            tableView.reloadSections(IndexSet(integer: Section.phone.rawValue), with: .none)
        }
    }

    // MARK: - Table data

    override func numberOfSections(in tableView: UITableView) -> Int {
        Section.allCases.count
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        switch Section(rawValue: section)! {
        case .language: return SessionStore.availableLanguages.count
        case .features: return FeatureRow.allCases.count
        case .translator: return TranslatorRow.allCases.count
        case .secretary: return 3
        case .phone: return 3
        case .account: return 1
        }
    }

    override func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String? {
        switch Section(rawValue: section)! {
        case .language: return NSLocalizedString("settings.section.hint_language", comment: "")
        case .features: return NSLocalizedString("settings.section.live_call", comment: "")
        case .translator: return NSLocalizedString("settings.section.translator", comment: "")
        case .secretary: return NSLocalizedString("settings.section.secretary", comment: "")
        case .phone: return NSLocalizedString("settings.section.phone", comment: "")
        case .account: return NSLocalizedString("settings.section.account", comment: "")
        }
    }

    override func tableView(_ tableView: UITableView, titleForFooterInSection section: Int) -> String? {
        switch Section(rawValue: section)! {
        case .language:
            return NSLocalizedString("settings.footer.language", comment: "")
        case .features:
            let base = NSLocalizedString("settings.footer.features", comment: "")
            return hintProviderNote.map { base + "\n\n" + $0 } ?? base
        case .translator:
            return NSLocalizedString("settings.footer.voice_provider", comment: "")
        case .secretary:
            return NSLocalizedString("secretary.personality.provider_note", comment: "")
        case .phone, .account:
            return nil
        }
    }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        switch Section(rawValue: indexPath.section)! {
        case .language:
            let cell = UITableViewCell(style: .default, reuseIdentifier: nil)
            let lang = SessionStore.availableLanguages[indexPath.row]
            cell.textLabel?.text = lang.name
            cell.accessoryType = (SessionStore.shared.language == lang.code) ? .checkmark : .none
            cell.accessibilityIdentifier = "cell-language-\(lang.code)"
            return cell

        case .features:
            switch FeatureRow(rawValue: indexPath.row)! {
            case .liveHints:
                return featureCell(title: NSLocalizedString("settings.feature.live_hints", comment: ""),
                                   isOn: liveHintsEnabled,
                                   identifier: "switch-live-hints",
                                   action: #selector(liveHintsChanged(_:)))
            case .hintProvider:
                return hintProviderCell()
            case .translation:
                return featureCell(title: NSLocalizedString("settings.feature.translation", comment: ""),
                                   isOn: translationEnabled,
                                   identifier: "switch-translation",
                                   action: #selector(translationChanged(_:)))
            }

        case .translator:
            let cell = UITableViewCell(style: .default, reuseIdentifier: nil)
            cell.selectionStyle = .none
            switch TranslatorRow(rawValue: indexPath.row)! {
            case .voice:
                cell.textLabel?.text = NSLocalizedString("settings.translator.my_voice", comment: "")
                let control = UISegmentedControl(items: [
                    NSLocalizedString("settings.translator.voice.male", comment: ""),
                    NSLocalizedString("settings.translator.voice.female", comment: ""),
                ])
                control.selectedSegmentIndex = SessionStore.shared.translatorVoice == .male ? 0 : 1
                control.accessibilityIdentifier = "segmented-translator-voice"
                control.addTarget(self, action: #selector(translatorVoiceChanged(_:)), for: .valueChanged)
                layoutSegmentedControl(control, in: cell)
            case .playback:
                cell.textLabel?.text = NSLocalizedString("settings.translator.playback", comment: "")
                let control = UISegmentedControl(items: [
                    NSLocalizedString("settings.translator.playback.voice", comment: ""),
                    NSLocalizedString("settings.translator.playback.text", comment: ""),
                ])
                control.selectedSegmentIndex = SessionStore.shared.translatorPlayback == .voice ? 0 : 1
                control.accessibilityIdentifier = "segmented-translator-playback"
                control.addTarget(self, action: #selector(translatorPlaybackChanged(_:)), for: .valueChanged)
                layoutSegmentedControl(control, in: cell)
            case .provider:
                cell.textLabel?.text = NSLocalizedString("settings.voice_provider.title", comment: "")
                let control = UISegmentedControl(items: [
                    NSLocalizedString("settings.voice_provider.elevenlabs", comment: ""),
                    NSLocalizedString("settings.voice_provider.cartesia", comment: ""),
                ])
                control.selectedSegmentIndex = SessionStore.shared.voiceProvider == .elevenlabs ? 0 : 1
                control.accessibilityIdentifier = "segmented-voice-provider"
                control.addTarget(self, action: #selector(voiceProviderChanged(_:)), for: .valueChanged)
                layoutSegmentedControl(control, in: cell)
            }
            return cell

        case .secretary:
            if indexPath.row == 2 { return chatVoiceCell() }
            let cell = UITableViewCell(style: .subtitle, reuseIdentifier: nil)
            if indexPath.row == 1 {
                cell.textLabel?.text = NSLocalizedString("secretary.personality.title", comment: "")
                cell.detailTextLabel?.text = NSLocalizedString("secretary.personality.entry", comment: "")
                cell.textLabel?.numberOfLines = 0
                cell.detailTextLabel?.numberOfLines = 0
                cell.accessoryType = .disclosureIndicator
                cell.accessibilityIdentifier = "cell-secretary-personality"
                return cell
            }
            let provider = SessionStore.shared.secretaryVoiceProvider
            cell.textLabel?.text = provider == .openai
                ? NSLocalizedString("settings.secretary.openai", comment: "")
                : provider.displayName
            cell.textLabel?.numberOfLines = 0
            cell.detailTextLabel?.text = provider == .retell
                ? "Merritt · TalkHint Engine: gpt-6.1-sol · medium"
                : NSLocalizedString(
                provider == .openai ? "settings.secretary.openai.detail" : "settings.secretary.clone.detail",
                comment: "")
            cell.detailTextLabel?.numberOfLines = 0
            cell.accessoryType = .disclosureIndicator
            cell.accessibilityIdentifier = "cell-secretary-voice-provider"
            return cell

        case .phone:
            let cell = UITableViewCell(style: .value1, reuseIdentifier: nil)
            if indexPath.row == 0 {
                cell.textLabel?.text = NSLocalizedString("profiles.personal_number", comment: "")
                cell.detailTextLabel?.text = myNumber ?? "—"
                cell.imageView?.image = UIImage(systemName: "phone")
                cell.accessibilityIdentifier = "cell-my-number"
            } else if indexPath.row == 1 {
                cell.textLabel?.text = NSLocalizedString("profiles.work_number", comment: "")
                let stateKey = profilesLoadFailed ? "profiles.load_failed" :
                    (profilesLoaded ? "profiles.not_connected" : "common.loading")
                cell.detailTextLabel?.text = profilesLoadFailed ? NSLocalizedString(stateKey, comment: "") :
                    (workNumber ?? NSLocalizedString(stateKey, comment: ""))
                cell.imageView?.image = UIImage(systemName: "briefcase")
                cell.accessibilityIdentifier = "cell-work-number"
            } else {
                cell.textLabel?.text = NSLocalizedString("profiles.cards_entry", comment: "")
                cell.textLabel?.numberOfLines = 0
                cell.imageView?.image = UIImage(systemName: "rectangle.stack")
                cell.accessibilityIdentifier = "cell-call-profiles"
            }
            cell.detailTextLabel?.textColor = .secondaryLabel
            cell.accessoryType = .disclosureIndicator
            return cell

        case .account:
            let cell = UITableViewCell(style: .default, reuseIdentifier: nil)
            cell.textLabel?.text = NSLocalizedString("settings.section.account", comment: "")
            cell.imageView?.image = UIImage(systemName: "person.crop.circle")
            cell.accessoryType = .disclosureIndicator
            cell.accessibilityIdentifier = "cell-account"
            return cell
        }
    }

    // MARK: - Selection

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        switch Section(rawValue: indexPath.section)! {
        case .language:
            let code = SessionStore.availableLanguages[indexPath.row].code
            SessionStore.shared.language = code
            tableView.reloadSections(IndexSet(integer: Section.language.rawValue), with: .none)
        case .features:
            break // handled by the UISwitch valueChanged action
        case .translator:
            break // handled by the segmented control
        case .secretary:
            if indexPath.row == 2 { break } // handled by the segmented control
            if indexPath.row == 1 {
                navigationController?.pushViewController(SecretaryPersonalityViewController(api: api), animated: true)
            } else {
                selectSecretaryProvider(at: indexPath)
            }
        case .phone:
            if indexPath.row == 0 {
                navigationController?.pushViewController(NumbersViewController(), animated: true)
            } else {
                navigationController?.pushViewController(CallProfilesViewController(), animated: true)
            }
        case .account:
            let account = AccountViewController()
            account.onLoggedOut = {
                let scene = UIApplication.shared.connectedScenes.first
                (scene?.delegate as? SceneDelegate)?.showRoot(loggedIn: false)
            }
            navigationController?.pushViewController(account, animated: true)
        }
    }

    // MARK: - Feature toggles

    private func selectSecretaryProvider(at indexPath: IndexPath) {
        let sheet = UIAlertController(
            title: NSLocalizedString("settings.secretary.choose", comment: ""),
            message: nil, preferredStyle: .actionSheet)
        for provider in [SecretaryVoiceProviderPreference.retell, .openai] {
            let title = provider == .openai
                ? NSLocalizedString("settings.secretary.openai", comment: "")
                : provider.displayName
            sheet.addAction(UIAlertAction(title: title, style: .default) { [weak self] _ in
                self?.applySecretaryProvider(provider)
            })
        }
        sheet.addAction(UIAlertAction(title: NSLocalizedString("common.cancel", comment: ""), style: .cancel))
        if let popover = sheet.popoverPresentationController {
            popover.sourceView = tableView
            popover.sourceRect = tableView.rectForRow(at: indexPath)
        }
        present(sheet, animated: true)
    }

    // Shared by the action-sheet handler and hosted UIKit tests.
    func applySecretaryProvider(_ provider: SecretaryVoiceProviderPreference) {
        SessionStore.shared.secretaryVoiceProvider = provider
        if provider == .openai {
            SessionStore.shared.secretaryOutgoingNumberId = nil
            if var draft = SessionStore.shared.pendingSecretaryCall, !draft.requestAttempted {
                draft.voiceProvider = .openai
                draft.secretaryNumberId = nil
                draft.secretaryBackendOrigin = nil
                _ = SessionStore.shared.savePendingSecretaryCall(draft)
            }
        }
        tableView.reloadSections(IndexSet(integer: Section.secretary.rawValue), with: .none)
    }

    private func featureCell(title: String, isOn: Bool, identifier: String, action: Selector) -> UITableViewCell {
        let cell = UITableViewCell(style: .default, reuseIdentifier: nil)
        cell.selectionStyle = .none
        cell.textLabel?.text = title
        let toggle = UISwitch()
        toggle.isOn = isOn
        toggle.onTintColor = Theme.green
        toggle.accessibilityIdentifier = identifier
        toggle.addTarget(self, action: action, for: .valueChanged)
        cell.accessoryView = toggle
        return cell
    }

    /// A full-width label above the control avoids accessoryView squeezing the
    /// title to "Translatio…" / "Voice…" on compact phones and larger type.
    private func layoutSegmentedControl(_ control: UISegmentedControl, in cell: UITableViewCell) {
        let label = UILabel()
        label.text = cell.textLabel?.text
        cell.textLabel?.text = nil
        label.font = .preferredFont(forTextStyle: .body)
        label.adjustsFontForContentSizeCategory = true
        label.numberOfLines = 0
        label.lineBreakMode = .byWordWrapping
        control.accessibilityLabel = label.text
        let stack = UIStackView(arrangedSubviews: [label, control])
        stack.axis = .vertical
        stack.spacing = 10
        stack.translatesAutoresizingMaskIntoConstraints = false
        cell.contentView.addSubview(stack)
        let margins = cell.contentView.layoutMarginsGuide
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: margins.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: margins.trailingAnchor),
            stack.topAnchor.constraint(equalTo: margins.topAnchor, constant: 4),
            stack.bottomAnchor.constraint(equalTo: margins.bottomAnchor, constant: -4),
        ])
    }

    @objc private func liveHintsChanged(_ sender: UISwitch) {
        updateFeature(liveHints: sender.isOn, sender: sender, previous: liveHintsEnabled) {
            self.liveHintsEnabled = sender.isOn
        }
    }

    @objc private func translationChanged(_ sender: UISwitch) {
        updateFeature(translation: sender.isOn, sender: sender, previous: translationEnabled) {
            self.translationEnabled = sender.isOn
        }
    }

    @objc private func translatorVoiceChanged(_ sender: UISegmentedControl) {
        SessionStore.shared.translatorVoice = sender.selectedSegmentIndex == 0 ? .male : .female
    }

    @objc private func translatorPlaybackChanged(_ sender: UISegmentedControl) {
        SessionStore.shared.translatorPlayback = sender.selectedSegmentIndex == 0 ? .voice : .text
    }

    /// "Chat voice: Agata / HintFox" — local only; the chat header orb follows it.
    private func chatVoiceCell() -> UITableViewCell {
        let cell = UITableViewCell(style: .default, reuseIdentifier: nil)
        cell.selectionStyle = .none
        cell.textLabel?.text = NSLocalizedString("settings.chat_voice.title", comment: "")
        let control = UISegmentedControl(items: [
            NSLocalizedString("chat.agata", comment: ""),
            ChatVoicePersona.hintFox.displayName,
        ])
        control.selectedSegmentIndex = SessionStore.shared.chatVoicePersona == .agata ? 0 : 1
        control.accessibilityIdentifier = "segmented-chat-voice-persona"
        control.addTarget(self, action: #selector(chatVoiceChanged(_:)), for: .valueChanged)
        layoutSegmentedControl(control, in: cell)
        cell.accessibilityIdentifier = "cell-chat-voice-persona"
        return cell
    }

    @objc private func chatVoiceChanged(_ sender: UISegmentedControl) {
        SessionStore.shared.chatVoicePersona = sender.selectedSegmentIndex == 1 ? .hintFox : .agata
    }

    @objc private func voiceProviderChanged(_ sender: UISegmentedControl) {
        SessionStore.shared.voiceProvider = sender.selectedSegmentIndex == 1 ? .cartesia : .elevenlabs
    }

    /// Persists a single toggle, reverting the switch on failure.
    private func updateFeature(liveHints: Bool? = nil, translation: Bool? = nil, sender: UISwitch, previous: Bool, apply: @escaping () -> Void) {
        apply()
        Task { @MainActor in
            do {
                let saved = try await api.setCallFeatureSettings(liveHintsEnabled: liveHints, translationEnabled: translation)
                liveHintsEnabled = saved.liveHintsEnabled
                translationEnabled = saved.translationEnabled
                sender.setOn(liveHints ?? translation ?? sender.isOn, animated: false)
            } catch {
                sender.setOn(previous, animated: true)
                if liveHints != nil { liveHintsEnabled = previous } else { translationEnabled = previous }
                showAlert(title: NSLocalizedString("settings.error.save", comment: ""), message: error.localizedDescription)
            }
        }
    }

    private func showAlert(title: String, message: String) {
        let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: NSLocalizedString("common.ok", comment: ""), style: .default))
        present(alert, animated: true)
    }
}
