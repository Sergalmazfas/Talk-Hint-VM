/**
 * Read-only evidence captured 2026-11-18. Not a claim that the current Dev
 * executable is this published build. No agent provisioning from this file.
 */
export const publishedBaseline = {
  verifiedAt: "2026-11-18T21:55:37.780Z",
  commit: "0a8d5860cf637bbdc45f572d344c00eb4907975e",
  sourceHash: "c8264bbaa0dfdfaf6656a7811600147c0ec402f79afb43cbac41bdbf89d21c22",
  builtAt: "2026-11-18T15:12:51.078Z",
  dirty: false,
  agentId: "agent_569c05c9fe36156264e8ff2e1f",
  // SHA-256 of the complete Get Agent response in its returned key order.
  // Changes in provider metadata/key order can change this evidence hash.
  configHash: "d4ec47e3b13bdbddb5329e592b148ec94d4e2397b07def4fee22585f0e94d0f5",
  configuration: {
    agent_name: "Агата · TalkHint · b9a3bbb7d2",
    response_engine: { type: "custom-llm",
      llm_websocket_url: "wss://talkhint.app/chat-agata-engine/{{agata_ticket}}" },
    voice_id: "retell-Merritt", language: ["ru-RU", "es-ES", "en-US"],
    responsiveness: 1, interruption_sensitivity: 0.85, enable_backchannel: false,
    post_call_analysis_model: null, post_call_analysis_data: null,
    end_call_after_silence_ms: 30000, max_call_duration_ms: 300000,
    data_storage_setting: "basic_attributes_only", webhook_events: [], fallback_voice_ids: [],
    contact_memory_config: { enable_read: false, enable_update: false },
  },
  flags: {
    source: "Production environment inspection: these four names are absent as env and secrets; source defaults apply.",
    readableAnswers: true, tables: true, memoryWrites: true, documentRecognition: true,
    places: true,
    placesEvidence: "Production secret-existence inspection 2026-11-18: GOOGLE_SERVICE_ACCOUNT_JSON exists; GOOGLE_MAPS_API_KEY absent. No values read and no Places requests made.",
  },
  sources: {
    "server/chat/provider.ts": "3eac59be8d61534275bd42c92f2c28c329442d9736110233297ba90d7bb9505c",
    "server/chat/agata/bridge.ts": "7deafccd074dd5bfe2f7a64955b2bcbbcb4d842ce3b2d097ce0511cf0bfe2d8c",
    "server/chat/agata/policy.ts": "f43cd11f541549ddd48b569cde3ca918dce1ab1c0fdfb35eb13040285bafa07b",
    "server/chat/agata/runtime.ts": "dabd64b70f085ee175045dd824d445f02d63d4aac29e18a5a8400bdad8c159ea",
    "server/chat/agata/store.ts": "146830d177b5e61a35bd9aed5d79c24057d4a44b436724ced0986ef7d2e3007e",
    "server/chat/service.ts": "fd20d5c980aa03539a394659c8555324375d338af5ceae56229c6cadd15ef304",
    "server/chat/repository.ts": "8eaef7bfb7acbbe843ec456382e1b82f554b982dcfb9313c2caaf5285cbc5990",
    "server/chat/intake.ts": "c952f8bc09b9371b1dbc0f99f49915d844bd833800c54cd5cf8d6f53e40ac7db",
    "server/chat/universalInstructions.ts": "1a17be757ecbbd1235771e1b2717141cc572185582ed041d94b861f4c7fd1d2c",
    "server/chat/personalHistory.ts": "50cf778e4cdd8e82a7d9a7162e201194e97357f7cc284961b0078566d30df5c3",
    "server/chat/memory/contracts.ts": "c4554424c9781d25f9b14ca4d8c819f92d1c44759c4d33e39329402020731dbf",
    "server/chat/memory/toolPolicy.ts": "c965582e899673e62692bfb4c1a16407a9cda9e5ca7ed8f8a36954eb0190d9e2",
    "server/chat/answerPresentation.ts": "4145695404b871e426f107d9e550aa2a72fe76b4cb7d634392b1cd9fd8d8b20f",
    "server/chat/plans.ts": "119fafbe853c350720bf1ff8cacf9333be23093a8bee3e9db56180519e72b8b9",
    "server/chat/planValidation.ts": "d103b639a9705af09a0ff83c30f628ab74a350f57f23efae24fffeb693df0855",
    "server/chat/places.ts": "164706e317ccd219e80c56ba13e2ae3734a8b02ec227ef26e18f771a8968a718",
    "server/chat/roundMeter.ts": "566beaa9d9a6cee3e2e43a6f2c3e4208a6b5e6bb9a82a66bade98de2109d58d1",
    "shared/teamReview.ts": "536260c62bdcff4367a4f16ba673a9b3cd168727ba9f13ecf9d6bb7d71aa2112",
    "shared/callPlan.ts": "7d428bf7cd95df45e2c7940bea6d74dbc79fff2c00d0b4ec633fab2521f47852",
    "server/chatgpt/actionsSchema.ts": "704f1933e112b5363395c163391e37983a0502c1abe5ca05db83fbf6167503f9",
    "server/documents/tools.ts": "782425f6c2ab608284a65f29b5476e6cdf4acf1656157d163408f2dd41c31e6e",
    "server/tables/tools.ts": "8fb76a3e12a0e23dcc45255719651dfa4cfe7142683496a08b9b30ca88a8db0d",
  },
} as const;
