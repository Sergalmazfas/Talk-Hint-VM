import Foundation

struct PreparedHintPlansResponse: Decodable {
    let plans: [PreparedHintPlan]
    let serverTime: String

    init(plans: [PreparedHintPlan] = [], serverTime: String = "") {
        self.plans = plans; self.serverTime = serverTime
    }
    private struct Element: Decodable {
        let value: PreparedHintPlan?
        init(from decoder: Decoder) throws { value = try? PreparedHintPlan(from: decoder) }
    }
    private enum CodingKeys: CodingKey { case plans, serverTime }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        plans = (try? c.decode([Element].self, forKey: .plans))?.compactMap(\.value) ?? []
        serverTime = (try? c.decode(String.self, forKey: .serverTime)) ?? ""
    }
}

struct PreparedHintPlan: Decodable {
    struct Opening: Decodable { let phraseEn: String; let translation: String }
    struct Details: Decodable {
        struct Question: Decodable { let q: String; let answer: String? }
        struct Disclosure: Decodable { let allowed: [String]; let forbidden: [String] }
        let goal: String
        let ownerFacts: [String]
        let sayAsk: [String]
        let expectedQuestions: [Question]
        let unknowns: [String]
        let disclosurePolicy: Disclosure
        let language: String
        let executor: String
        let targetPhone: String?
    }
    let id: String
    let planHash: String
    let createdAt: String
    let expiresAt: String
    let plan: Details
    var opening: Opening? = nil

    var expiration: Date? {
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = parser.date(from: expiresAt) { return date }
        parser.formatOptions = [.withInternetDateTime]
        return parser.date(from: expiresAt)
    }

    func isUsable(at date: Date) -> Bool {
        guard plan.executor == "hint", let expiration else { return false }
        return expiration > date
    }
}

/// 025: `hintPlan` of a `prepare_opening` — the questionnaire plan the server already saved
/// (id, SHA-256 planHash, optional E.164 targetPhone). Optional: absent = legacy opening.
struct PrepareHintPlanRef: Equatable {
    let id: String
    let planHash: String
    let targetPhone: String?

    enum Field: Equatable {
        /// Old server / nothing saved: legacy path, never a block.
        case absent
        /// Present but broken: named rule, logged and ignored (legacy path).
        case invalid(String)
        case valid(PrepareHintPlanRef)
    }

    static func field(_ raw: Any?) -> Field {
        guard let raw, !(raw is NSNull) else { return .absent }
        guard let object = raw as? [String: Any] else { return .invalid("hintPlan.object") }
        guard let id = object["id"] as? String, id.count == 36, UUID(uuidString: id) != nil else {
            return .invalid("hintPlan.id")
        }
        guard let hash = object["planHash"] as? String, isPlanHash(hash) else { return .invalid("hintPlan.planHash") }
        let phone: String?
        switch object["targetPhone"] {
        case nil, is NSNull: phone = nil
        case let value as String where isE164(value): phone = value
        default: return .invalid("hintPlan.targetPhone")
        }
        return .valid(PrepareHintPlanRef(id: id.lowercased(), planHash: hash.lowercased(), targetPhone: phone))
    }

    struct HoldSkip: Error, Equatable {
        /// nil for the legacy opening (nothing to log).
        let check: String?
    }

    /// 025: which plan to hold after an applied opening. Bound to the number this very
    /// confirmation sent: a plan for another (or no) number is not used.
    static func hold(_ field: Field, goal: String, sentPhone: String?) -> Result<SelectedHintPlan, HoldSkip> {
        switch field {
        case .absent: return .failure(HoldSkip(check: nil))
        case .invalid(let check): return .failure(HoldSkip(check: check))
        case .valid(let ref):
            guard ref.targetPhone == sentPhone else { return .failure(HoldSkip(check: "hintPlan.targetPhoneMismatch")) }
            guard !goal.isEmpty else { return .failure(HoldSkip(check: "hintPlan.goal")) }
            return .success(SelectedHintPlan(id: ref.id, planHash: ref.planHash, targetPhone: ref.targetPhone, goal: goal))
        }
    }

    static func isPlanHash(_ value: String) -> Bool {
        value.count == 64 && value.unicodeScalars.allSatisfy { CharacterSet(charactersIn: "0123456789abcdefABCDEF").contains($0) }
    }
    /// Same rule as the dialer (HomeViewController.startCall): the backend only dials E.164.
    static func isE164(_ value: String) -> Bool {
        value.range(of: "^\\+[1-9]\\d{6,14}$", options: .regularExpression) != nil
    }
    /// The owner's chosen number on the call screen as E.164, nil when it is not one.
    static func e164(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let cleaned = raw.components(separatedBy: CharacterSet(charactersIn: " -()")).joined()
        return isE164(cleaned) ? cleaned : nil
    }
}

/// 025: the saved Hint plan the owner chose (questionnaire answer or the saved-plans list).
/// Memory only; it is used by the next ordinary call tap — never starts a call by itself.
struct SelectedHintPlan: Equatable {
    let id: String
    let planHash: String
    let targetPhone: String?
    let goal: String
}

/// PREP intent takes precedence over an unrelated pending chat plan.
struct HintCallPreparation {
    let goal: String
    let opening: PreparedHintPlan.Opening
    let parameters: [String: String]
    /// 025: why the owner's chosen plan was not used (nil when used or none was chosen).
    private(set) var chosenPlanSkipped: String?

    init(number: String, goal: String, response: PreparedHintPlansResponse,
         localOpening: PreparedHintPlan.Opening? = nil, now: Date? = nil,
         chosen: SelectedHintPlan? = nil) {
        let clock = ISO8601DateFormatter()
        clock.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let reference = now ?? clock.date(from: response.serverTime) ?? Date()
        // 025: the plan the owner chose is used only with its own number and exact hash while
        // the server still lists it as usable. Otherwise the call goes ahead without a saved
        // plan (027: no other plan is substituted) — this is never a block.
        var preferred: PreparedHintPlan?
        var goal = goal
        var localOpening = localOpening
        if let chosen {
            if let phone = chosen.targetPhone, phone != number {
                chosenPlanSkipped = "plan.targetMismatch"
            } else if let plan = response.plans.first(where: { $0.id.lowercased() == chosen.id }) {
                if plan.planHash.lowercased() != chosen.planHash { chosenPlanSkipped = "plan.hashMismatch" }
                else if !plan.isUsable(at: reference) { chosenPlanSkipped = "plan.expired" }
                else if plan.plan.targetPhone != chosen.targetPhone { chosenPlanSkipped = "plan.targetMismatch" }
                else { preferred = plan }
            } else {
                // Consumed/cancelled/expired plans are not listed by the server.
                chosenPlanSkipped = "plan.notFound"
            }
            // 027: the goal of a plan bound to another number never goes to this one.
            if chosenPlanSkipped == "plan.targetMismatch", chosen.goal == goal {
                goal = ""
                localOpening = nil
            }
        }
        // 027: the owner's exact choice outranks any other pending plan; when it cannot be
        // used, no other ("newest") plan is substituted — the call goes ahead without a plan.
        let selected = chosen != nil ? preferred : response.plans.first {
            $0.isUsable(at: reference) &&
            ($0.plan.targetPhone == number || ($0.plan.targetPhone == nil && !goal.isEmpty)) &&
            (goal.isEmpty || $0.plan.goal == goal)
        }
        self.goal = selected?.plan.goal ?? goal
        self.opening = selected?.opening ?? localOpening ?? .init(
            phraseEn: "Hi, may I ask you a quick question?", translation: "")
        var params: [String: String] = ["HintPrepared": "1"]
        if let selected {
            params["HintPlanId"] = selected.id
            params["HintPlanHash"] = selected.planHash
        }
        if selected == nil && !self.goal.isEmpty {
            params["HintGoal"] = self.goal
            params["HintOpening"] = self.opening.phraseEn
            params["HintOpeningTranslation"] = self.opening.translation
        }
        var bounded = Self.bounded(params, number: number)
        // 027: the owner's chosen plan also carries ITS goal as HintGoal in the same request.
        // The server matches HintGoal exactly against the plan's goal, so it is sent only
        // when it fits untruncated; otherwise it is omitted (the server reads the plan's goal).
        if let preferred {
            let planGoal = preferred.plan.goal
            var withGoal = params
            withGoal["HintGoal"] = planGoal
            let candidate = Self.bounded(withGoal, number: number)
            if !planGoal.isEmpty, planGoal == planGoal.trimmingCharacters(in: .whitespacesAndNewlines),
               candidate["HintGoal"] == planGoal, candidate["HintPlanId"] == preferred.id {
                bounded = candidate
            }
        }
        self.parameters = bounded
    }

    /// Twilio documents 800 bytes for JS params (31103); iOS documents no
    /// separate number. Use the same conservative bound INCLUDING To and keys,
    /// URL-encoded, not character count. Never truncate a saved plan id/hash.
    static func bounded(_ input: [String: String], number: String) -> [String: String] {
        var result = input
        for (key, bytes) in [("HintGoal", 160), ("HintOpening", 100), ("HintOpeningTranslation", 80)] {
            if let value = result[key] { result[key] = utf8Prefix(value, bytes: bytes) }
        }
        for key in ["HintOpeningTranslation", "HintOpening", "HintGoal"] {
            while encodedSize(result.merging(["To": number]) { _, new in new }) > 800,
                  let value = result[key], !value.isEmpty {
                result[key] = String(value.dropLast())
            }
        }
        // Malformed server ids must not make a call impossible.
        if encodedSize(result.merging(["To": number]) { _, new in new }) > 800 {
            return ["HintPrepared": "1"]
        }
        return result
    }
    static func encodedSize(_ params: [String: String]) -> Int {
        var c = URLComponents()
        c.queryItems = params.sorted { $0.key < $1.key }.map { URLQueryItem(name: $0.key, value: $0.value) }
        return c.percentEncodedQuery?.utf8.count ?? 0
    }
    private static func utf8Prefix(_ value: String, bytes: Int) -> String {
        var result = ""
        for character in value {
            guard result.utf8.count + String(character).utf8.count <= bytes else { break }
            result.append(character)
        }
        return result
    }
}
