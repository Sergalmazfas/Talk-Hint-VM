#!/usr/bin/env python3
"""Require successful native XCTest execution, including real URL regression tests."""
import json
import subprocess
import sys

REQUIRED_TESTS = {
    "ChatVoiceCaptureHealthTests": (
        "testConfigurationChangeAllowsExactlyOneRecovery",
        "testStoppedEngineRecoversButFailedRestartFails",
        "testNoBuffersTimesOutWithoutAnySampleCallback",
        "testBuffersKeepWatchdogAliveAndStallFails",
        "testRevokedAccessPlaybackOrNoRecordingNeverRestarts",
        "testIdleBetweenUtterancesDoesNotHaveInputTimeout",
        "testOwnEngineNotificationRestartsAndForeignEngineIsIgnored",
        "testRestartErrorTerminatesAndDoesNotLoop",
        "testClosingCancelsQueuedRecoveryAndRemovesObserver",
        "testWatchdogFailsWithoutAnyNotificationOrAudioCallback",
        "testRouteHandoverDuringPlaybackFailsWithoutReplayingOutput",
        "testLostOwnershipDuringRecoveryNeverRestartsInput",
    ),
    "ChatVoicePresentationTests": (
        "testVoiceViewportShowsOnlyLatestNonemptyUtterance",
        "testRussianEnglishAndSpanishVoiceStringsAreLocalizedAndProviderFree",
    ),
    "ChatVoiceScreenTests": (
        "testFullScreenLoadsWithoutNetworkOrMicrophone",
        "testFullScreenLaysOutOnSmallAndLargeScreensInBothThemes",
    ),
    "ChatVoiceInputPolicyTests": (
        "testSpeakerEchoNeverInterruptsOrSubmits",
        "testLoudTransientAndBrokenCandidateDoNotInterrupt",
        "testSustainedVoiceInterruptsOnceAndNeedsHalfSecondBeforeSubmission",
        "testQuietUserAfterPlaybackUsesNormalThresholdAndSilenceCannotSubmit",
        "testShortYesAndInvalidLevelsAreNotSubmitted",
        "testLastReliableUserLanguageOverridesInterfaceButUnknownDoesNot",
        "testHistoryRetriesOnlyNetworkAndAtMostTwice",
    ),
    "ChatVoiceRequestTests": (
        "testTranscriptionPassesHintWithoutChangingEndpointOrModel",
        "testOldServerCapabilitiesDoNotImplyNewVoiceSupport",
        "testPlanRunnerCannotStartAfterScreenOwnershipIsLost",
    ),
    "ChatVoiceClientPolicyTests": (
        "testOnlyExactHTTPSProductionOriginIsPermitted",
        "testProductionDoesNotTrustOtherOrigins",
        "testDevelopmentDoesNotEnableProduction",
        "testIsolatedPreviewAndValidationNeverEnableVoice",
        "testCompiledValidationBuildRemainsIsolated",
    ),
    "ChatVoiceOrbTests": (
        "testLevelRejectsInvalidSamples",
        "testAudioScaleUsesOnlyListeningAndSpeaking",
        "testRenderAllStatesWithBothThemesAndFallback",
        "testReduceMotionRendersWithoutAudio",
    ),
    "ChatVoiceSessionTests": (
        "testYesAloneCannotAuthorizeAnything",
        "testOnlyCompleteAudibleReadbackCanArmExactPlanOnce",
        "testInterruptedAudioCannotArmApproval",
        "testQueuedTextIsNotAnAudibleReadback",
        "testCorrectionStaleCardAndNoNeverApprove",
        "testCloseInvalidatesPermissionAndReadbackCallbacks",
    ),
    "ChatVoiceSpeechStateTests": (
        "testPauseProposalDoesNotSilentlyChangeTheActiveTimer",
        "testFirstSentenceIsAvailableBeforeTheWholeReply",
        "testDecimalPriceIsNotCutAtTheDot",
        "testUTF16OffsetsAndNoRepeatedSentence",
        "testOneTurnTimingIncludesVadAndDeviceOutputEstimate",
        "testNoTimingCanBeClaimedWithoutAudioRender",
    ),
    "SceneLaunchTests": (
        "testLoggedInRootLoadsCallsScreen",
        "testLoggedInFlagWithoutStoredSessionShowsLogin",
    ),
    "ChatAPITests": (
        "testSendUsesAuthenticatedContractAndStableClientRequestId",
        "testAttachmentInfoEnvelopeMatchesServerShape",
        "testOwnerMismatchStopsBeforeTransport",
    ),
    "ChatPhoneContextTests": (
        "testLocationCallbackSnapshotPreservesFixWithoutSharingDelegateObjects",
        "testActionContextDoesNotRequireAProfession",
        "testOutboxPersistsExactPhoneSnapshotForIdempotentRetry",
        "testLegacyOutboxWithoutContextStillDecodes",
    ),
    "ChatOutboxTests": (
        "testSessionScopeNeverAuthorizesAnotherOrMissingOwner",
        "testOutboxIsOwnerAndOriginScopedAndKeepsIdempotencyKey",
        "testMergeUpdatesExistingAndOrdersBySequence",
        "testMergeReconcilesCanonicalLowercaseClientRequestId",
    ),
    "ChatApprovedScreenTests": (
        "testApprovedTypographyIsOptInAndReadable",
        "testFullscreenHasLeadingMenuAndExitWithoutTabs",
        "testSeparateOrbAndLargeControlsFitSmallScreen",
        "testNativeLightAndDarkScreenshots",
        "testRecordingAndRecognitionUseExistingBarWithoutAudio",
        "testKeyboardEditingScreenshotAndDraftRemainEditable",
    ),
    "ChatCopyPhoneTests": (
        "testHistoryDTOPhoneItemRendersVisibleButtonThatCopiesOnlyTheNumber",
        "testGeneratingThenCompleteHistoryAddsPhoneButton",
        "testRefreshAfterAgataReplacesRowAndShowsPhoneButton",
        "testSeveralCopyItemsShowTwoButtonsAndMenu",
        "testLiveVoiceFrameHasNoCopyControls",
    ),
    "ChatFileCardTests": (
        "testMessageAttachmentsDecodeWithDownloadUrlAndLegacyIdsFallback",
        "testChatBinaryAcceptsSafeFileTypesAndRejectsHTMLRedirectsAndForeignURLs",
        "testPreviewFileHasRealExtensionAndSanitizedName",
        "testFileCardsShowNameAndTypeForUserAndAssistantMessages",
        "testTappingCardOpensFullScreenQuickLookWithShareOfRealFile",
        "testOwnerAttachmentWithoutDownloadUrlUsesAttachmentRoute",
    ),
    "ChatDeviceAgendaTests": (
        "testOpeningCalendarDoesNotPromptReadWriteOrUseServer",
        "testCalendarPermissionDoesNotGrantRemindersAndGrantDoesNotWrite",
        "testDeniedRemindersStillShowExistingAssignmentsWithoutCallingAnyone",
        "testServerFailureIsNotAnEmptySuccessfulAssignmentsList",
        "testDeviceReadFailureIsAnExplicitRetry",
        "testDifferentOwnerCannotReadOrRequestPermission",
        "testRevokedPermissionAndChangedOwnerHidePreviouslyLoadedRows",
        "testReminderEditorDoesNotSaveUntilExplicitSaveAndRejectsChangedOwner",
        "testReminderEditorCancelDoesNotWriteOrDelete",
        "testDueDateWithoutEmbeddedCalendarIsStillRecognized",
        "testAgataMenuConfirmationDoesNotCreateSessionOrSendMessages",
        "testCalendarAndTasksLightDarkSnapshotsUseOnlyFakes",
    ),
    "ChatNavigationTests": (
        "testEntryInterceptsWithoutChangingPhoneTab",
        "testFullscreenChatIsRetainedAcrossExitAndReopen",
        "testBackAndDrawerUseDifferentActions",
        "testDrawerOpensExistingSettingsAndNativeBackReturns",
        "testDraftAndReadingPositionSurviveExitAndReopen",
        "testReadingAnchorSurvivesGrowthDuringReopen",
        "testExternalTabSelectionDoesNotDismissCallOverlay",
        "testCompactDrawerScrollsAndFutureDestinationsAreDisabled",
        "testPhoneScreensDoNotDuplicateSettingsOrChatMenu",
        "testDrawerDismissKeepsDraftAndSameChat",
        "testDrawerSeparatesUnavailableGroupAndRecentChats",
        "testComposerPlaceholderIsNotEditableTextOrDraft",
        "testOldConversationTitlesLoseOnlyLeadingHint",
        "testSettingsFullWidthLabelsAndLightDarkSnapshots",
        "testEnabledTablesStayOutsideUnavailableGroup",
    ),
    "CopilotFreezeNavigationTests": (
        "testFiveVisibleTabsPreserveStableIdentifiersAndNoCopilot",
        "testSecretaryAndHistoryCanBeSelectedByIdentityAfterRemoval",
    ),
    "ChatDictationTests": (
        "testPermissionAndRecordingAreSingleFlight",
        "testDeniedOrCancelledPermissionCannotStartLate",
        "testStopAndRetryCannotDuplicateActiveRecognition",
        "testRecognitionOnlyProducesEditableTextNotSend",
        "testExistingDraftIsNotOverwritten",
        "testSelectedTextAndUTF16AreHandled",
        "testSilencePreservesCaptureAndRequiresExplicitRetry",
        "testErrorDoesNotAutomaticallyRetry",
        "testCancelMakesLateNetworkResultInert",
        "testDifferentOwnerConversationOrDraftRevisionCannotReceiveResult",
        "testDraftAndAttachmentRestoreIsOwnerAndOriginScoped",
        "testBarCancelStopAndRetryAreSeparateWithoutAudio",
        "testOrbStaysDisabledAndComposerHasSeparateMicrophone",
    ),
    "HintDtmfTests": (
        "testAllTwelveKeysDispatchExactlyOnce",
        "testInvalidAndDisconnectedDigitsNeverDispatch",
        "testReconnectDoesNotReplayEarlierKeyPresses",
        "testKeypadButtonsDispatchAndCompactScreenCanScroll",
        "testFailedDispatchShowsErrorWithoutDisplayingUnsentDigits",
    ),
    "TranslatorDtmfTests": (
        "testTranslatorScreenHasKeypadButtonThatOpensKeypad",
        "testKeypadDigitsAreSentInOrderWithCallSid",
        "testMissingCallSidDisconnectedOrInvalidDigitsAreUnavailable",
        "testServerRefusalIsShownInOpenKeypadWithoutClosingIt",
        "testDtmfRequestPostsDigitsAndCallSidWithBearer",
        "testDtmfRequestNon2xxThrows",
    ),
    "TranslatorGuestStatusTests": (
        "testDecodesEveryGuestStatusWithRawStatus",
        "testGuestStatusWithoutRawStatusOrStatusField",
        "testSocketConnectAloneDoesNotShowListening",
        "testEveryGuestStatusUpdatesStatusLabel",
        "testGuestStatusStringsAreExactInRussianAndEnglish",
        "testAllFiveLocalesHaveIdenticalKeys",
    ),
    # 039: «Говорю сам» push-to-talk → POST /api/translator/<callSid>/passthrough.
    "TranslatorSpeakSelfTests": (
        "testSpeakSelfButtonExistsWithIdleTitle",
        "testPressHighlightsAndReleaseClearsWithOnThenOffRequests",
        "testTouchUpOutsideAndCancelAlsoRelease",
        "testServerAutoStopClearsHighlightWithoutRequest",
        "testServerErrorClearsHighlightWithoutEndingCall",
        "testTeardownWhileActiveSendsOff",
        "testMissingCallSidOrSenderDisablesButton",
        "testPassthroughRequestPostsOnFlagToCallPathWithBearer",
        "testPassthroughRequestNon2xxThrows",
        "testSpeakSelfStringsInAllFiveLocales",
    ),
    # 040: «Продиктовать номер» → POST /api/translator/<callSid>/speak-digits.
    "TranslatorSpeakDigitsTests": (
        "testKeypadFromTranslatorHasSpeakDigitsButton",
        "testKeypadWithoutSpeakSenderHasNoSpeakButton",
        "testTypedDigitsAreSpokenWithoutDtmfAndFieldClearsOn200",
        "testDictationIsCappedAtTwentyDigits",
        "testServerErrorIsShownKeepsDigitsAndKeypad",
        "testUnavailableCallOrInvalidDigitsAreNotSent",
        "testSpeakDigitsRequestPostsDigitsToCallPathWithBearer",
        "testSpeakDigitsRequestNon2xxThrows",
        "testSpeakDigitsStringsInAllFiveLocales",
    ),
    # 038: Katya live call — immediate screen, return strip, «Вы и Катя», whispers.
    "SecretaryKatyaLiveCallTests": (
        "testCallOpensKatyaLiveScreenImmediately",
        "testCallFromChatPresentsLiveScreenOverChatImmediately",
        "testRouterOpensLiveScreenOnSecretaryTabFromAnyTab",
        "testReturnBannerShowsOnEveryTabWhileLiveScreenIsMinimized",
        "testCenterSyncEndsStripWhenTaskFinishesAndPicksUpActiveTask",
        "testDecodesOwnerQuestionResolvedAndWhisperAck",
        "testOwnerQuestionShowsThirtySecondCountdownAndSkipInsidePanelWithoutCoveringFeed",
        "testResolvedAndWhisperAckRenderMaskedTextInPanel",
        "testSkipSendsOwnerReplySkipAndClosesQuestion",
        "testTextGoesToWhisperWithoutQuestionAndToOwnerReplyWithQuestion",
        "testSensitiveSecret422ShowsWarningNextToPanel",
        "testPressAndHoldMutesPlaybackRecordsAndSendsAudioClip",
        "testDeniedMicrophoneShowsHintAndNeverRecords",
        "testFeedShowsOriginalAndTranslationFromSubtitle",
        "testHeaderShowsKatyaTitleNumberAndTimer",
        "testTakeoverIsHonestAndDoesNotEndTheCall",
        "testAllFiveLocalesHaveIdenticalKeysAndNewStrings",
    ),
    "CallAudioRouteControlTests": (
        "testInCallKeepsButtonAudioRouteIdentifierOnSharedControl",
        "testTranslatorUsesSharedControlWithCurrentDeviceCaption",
        "testSecretaryLiveUsesSharedControl",
        "testCaptionAndIconFollowCurrentRouteAndRouteChangeNotification",
        "testMenuListsPhoneSpeakerAndConnectedDevicesOnce",
        "testSelectAppliesChoiceAndRespectsGate",
        "testConnectedHeadphonesOrBluetoothAreNeverOverriddenBySpeakerDefault",
        "testCallManagerAudioActivationDoesNotForceSpeaker",
    ),
    "PreparedHintPlansTests": (
        "testDecodesCommonPlanAndUnknownAnswers",
        "testAuthenticatedPreviewUsesGETAndNoBody",
        "testMissingLoginDoesNotReadPlans",
        "testPreviewServiceFailureIsNotEmpty",
        "testPreviewDisplaysGoalNumberAnswersAndExpiry",
        "testExpiredAndNonHintPlansAreHidden",
        "testReadOnlyViewHasNoCallControls",
        "testRefreshFailureShowsErrorNotEmpty",
        "testCancelledRefreshCannotRepopulatePlan",
        "testVisualFixturesSavedPlanCompactLightAndDark",
        "testVisualFixturesLargeTypeReachesLastField",
        "testVisualFixturesLoadingEmptyAndError",
    ),
    "SecretaryPersonalityTests": (
        "testSettingsFixtureProvidesBothValidCallProfiles",
        "testSecretaryIDsKeepHyphensAndUUIDsWithoutDoubleEncoding",
        "testSecretaryIDsCannotInjectRoutesOrAlreadyEncodedEscapes",
        "testSavedKatyaV2IsReadBackByNewClientWithoutChangingOtherLine",
        "testUnsafeIDsFailBeforePersonalityTransport",
        "testPersistedSetupDecodesPinnedKatyaAndExplicitCards",
        "testLegacyDraftDoesNotAcquireANumberOrNewRequestID",
        "testNumberAndBackendSurviveAmbiguousRequestRecovery",
        "testCatalogUsesServerIdentityAndPagination",
        "testMissingAuthenticationNeverReachesPersonalityTransport",
        "testOutgoingReadRejectsWrongProtocolProviderOrNumber",
        "testPersonalityAPIUsesExactPathsQueriesBearerAndExplicitSaveBody",
        "testSaveHTTPFailuresAndCrossProfileCardsAreExplicit",
        "testLostResponseRetryUsesSameRequestLineOriginAndProvider",
    ),
    "SecretaryPersonalityUITests": (
        "testLateSavedResponseCannotChangePreferencesAfterLeavingScreen",
        "testLateFailedSaveDoesNotPresentOnDetachedController",
        "testReturnAfterInterruptedSaveReadsSameLineWithoutAnotherPUT",
        "testOlderLineResponseCannotReplaceNewerLineSelection",
        "testLateCatalogDetailCannotSelectCharacterAfterBack",
        "testSettingsKatyaCharacterExplicitCardsSaveAndReopen",
        "testPersonalWorkLineSheetAndPermissionsStaySeparate",
        "testSaveServerErrorKeepsDraftAndAllowsRetryWithoutLocalCommit",
        "testGPTAndRetellSelectionOnlyChangesFutureDrafts",
        "testSavingNewSetupCannotRewriteAmbiguousRequestAndBackendMismatchNeverSends",
        "testHomeRestoresAmbiguousRequestAfterLostResponseWithoutAnotherCall",
        "testHomeBackendChangeShowsErrorWithoutSendingOrUnlockingDraft",
        "testPendingSecretaryDraftIsIsolatedAcrossOwnerAccounts",
        "testPendingDraftStorageSeparatesDevelopmentAndProductionOrigins",
        "testHomePreconfirmSummaryIncludesExactTaskAndRetellRuntime",
    ),
    "SecretaryMonitorAudioTests": (
        "testTranscriptConnectionDoesNotClaimAudioIsPlaying",
        "testAudioRequiresPacketsThenPlaybackEvidence",
        "testReconnectCannotReuseOldPlaybackEvidence",
        "testPartyNodesUseDifferentMixerInputsWithoutStartingAudio",
        "testMuLawDecodeSilenceAndBothPolarities",
        "testRecoveryIsThrottledAndStopsAfterThreeAttempts",
        "testOnlyPlaybackEvidenceResetsAutomaticRecoveryBudget",
        "testOwnerRetryDoesNotClaimFailureWasRepaired",
        "testDiagnosticErrorCodeDoesNotExposeDescriptionsOrUnknownDomains",
        "testRealEngineRendersBothSyntheticTracksWithoutNetworkOrMicrophone",
    ),
    "NativeSessionStorageTests": (
        "testRealKeychainCanStoreReadAndDeleteSessionToken",
    ),
    "InCallCaptionTests": (
        "testPrepareOpeningUsesOnlyBottomBannerAndTranslationStaysCollapsed",
        "testIncomingScreenDoesNotConsumePreparedOutgoingGoalOrOpening",
        "testGuestAndOwnerLiveCardsAreIndependent",
        "testReconnectIndicatorAcrossFullRetryCycle",
        "testManualReconnectButtonReArmsStreamAfterTerminalFailure",
        "testSignInSuccessReArmsStreamAndRestoresReconnect",
        "testLateSocketFailureCannotTearDownManualRetry",
        "testTransportAuthRejectionRequiresSignInWithoutAutomaticRetry",
    ),
    "SecretaryVoicePreferenceTests": (
        "testDefaultDoesNotInheritTranslatorProvider",
        "testOldPersistedDraftStillDecodesItsExplicitProvider",
    ),
    "CallProfilesTests": (
        "testNativeValidationUsesAnIsolatedBackend",
        "testCardProfileIsAQueryAndNotAnEncodedPath",
        "testNonQueryPathsKeepTheirExistingDestination",
    ),
    "KnowledgeCardsTests": (
        "testScopedCRUDUsesExactURLsBearerAndJSON",
        "testMissingTokenNeverReachesTransport",
        "testHTTPFailuresRemainExplicitForEveryCardOperation",
        "testBadPayloadAndCrossScopeResponseFailClosed",
        "testListShowsHTTPErrorsAndRecoversAfterDisconnect",
        "testLateReadCannotOverwriteNewerReadOrResurrectDeletedCard",
        "testLateSuccessCannotHideNewerError",
        "testDelayedPersonalResponseCannotChangeWorkOrSharedScreen",
        "testEditorKeepsDraftAndAllowsRetryAfterFailure",
        "testDeleteFailurePreservesRowAndOffersRetry",
        "testNativeNavigationCreateEditDeleteAndReopenKeepsScope",
    ),
    "SecretaryTranscriptRenderingTests": (
        "testFirstLiveSecretaryAndGuestTurnsHaveAttachedConstraints",
        "testRecoveredSnapshotAndReplayDoNotCrashOrDuplicateTurns",
        "testLegacyTranscriptSnapshotRestoresWithoutDuplicates",
        "testLiveUpdateAfterRecoveryReusesTheExistingCard",
        "testEmptyTurnsDoNotCreateCards",
        "testUnavailableTwilioSourceDoesNotOfferRecreationOrDisableEnd",
        "testSourceTrackReceiptIsNotPresentedAsAudibleProof",
        "testLegacyServerWithoutMonitoringCapabilityKeepsExistingFeedBehavior",
        "testReappearingFeedDiscoversSourceThatStartedWhileMonitorWasHidden",
        "testFeedResetKeepsLocalAudioFailureAndDiagnosticVisible",
        "testSourceLossDoesNotEraseLocalFailureOrDisableHangup",
        "testPacketsAndFeedResetCannotClearFailureBeforePlayback",
        "testBadPacketsNeverEnqueueAndHiddenScreenCannotRecoverOrRender",
        "testNotReadyPlayerRetriesLocallyWithoutAnotherFeedSubscription",
        "testInterruptionWithoutResumePermissionCannotRestartOnPackets",
    ),
    "CallAudioDeviceRouterTests": (
        "testOrdinaryCallsUseOnlyStandardDeviceAndWaitForCallKit",
        "testCopilotKeepsItsCustomDeviceAndPrivatePreparation",
        "testNeverSwapsDuringActiveOrDisconnectingCalls",
        "testNextOrdinaryCallDoesNotInheritCopilotDevice",
    ),
    # 008: HintFox second voice, fixtures only (no paid network).
    "ChatHintFoxVoiceTests": (
        "testCapabilityRequiresExactV1DevContract",
        "testUnsupportedCapabilityTapMakesNoRequestsCaptureOrPermissionPrompt",
        "testAgataPersonaKeepsItsOwnPathAndNeverTouchesHintFox",
        "testFixtureSessionPrepareSocketStartReadyThenPCM",
        # 022: spoken language from the conversation choice, not the UI.
        "testVoiceLanguageComesFromConversationChoiceNotInterface",
        "testLiveDependenciesReadSavedConversationLanguageNotUI",
        "testCabinAudioFactsAndNoUnsupportedRealtimeFields",
        "testReadyValidationAndSessionIdentity",
        "testResamplerProducesFinite24kFramesFromDeviceRates",
        "testStopOrPersonaChangeAtEachAwaitPreventsLaterWork",
        "testLostPrepareIsNotRetriedAndNextTapIsAFreshRequest",
        "testNoDoubleTapAndNoParallelAudioSession",
        "testServerRefusalsAndMonthlyLimitAreExplainedWithoutHiddenRetry",
        "testStreamingSilenceAndBoundedPlaybackOverflowIsVisible",
        "testQueuedOnlyInterruptKeepsConnectionAndResetChangesEpoch",
        "testActiveTailInterruptEndsHonestlyWithoutPaidReconnect",
        "testStopBackgroundAndInterruptionReleaseAudioBeforeNetwork",
        "testPartialSavedAndHistoryRefreshDoNotDuplicateOrUseNormalSend",
        "testStorageErrorNeverClaimsSaved",
        "testHintFoxLatencyIsSignalEstimateAndAmbiguityIsNeverZero",
        "testAgataLatencyHasNoRenderHookAndStaysNull",
        "testSameOriginRequestsRejectRedirectsAndArbitraryURLs",
        "testLightDarkLargeTextChatStaysVisibleDuringFixtureConversation",
        "testInstallOverKeepsChatsSettingsAndSelectionReadable",
    ),
    # 009: owner-only production pilot (v2) beside the unchanged Dev v1, fixtures only.
    "ChatHintFoxPilotTests": (
        "testCapabilityGrantsOnlyExactDevV1OrProductionPilotV2",
        "testIncompatibleCapabilitiesMakeNoHintFoxTrafficPermissionOrAgataFallback",
        "testProductionPilotFullPathUsesRevision9BodyStartAndReady2",
        "testDevContractStillUsesRevision8BodyStartAndReady1",
        "testPrepareIdentityMismatchStopsPreparedSessionWithoutSocket",
        "testReadyIdentityMismatchStopsBeforePCM",
        "testRefreshedCapabilityCannotMixVersionsAcrossAwaits",
        "testPilotRefusalsAndAccessRevokedReleaseAudioWithoutPaidReconnect",
        "testAccessRevokedDisablesFoxInChatUntilCapabilitiesReload",
    ),
    # 015/023: named frame checks; an anomalous WS frame is logged and skipped, never a stop.
    "ChatHintFoxProtocolCheckTests": (
        "testExactProductionReadyPassesMatches",
        "testEachWrongReadyFieldNamesItsOwnCheck",
        "testOnScreenCodeNamesTheCheck",
        "testProductionReadyTextStartsMicrophoneAndAudioAppend",
        "testInterruptResetThenAudioPlays",
        "testEveryRejectedFrameIsLoggedSkippedAndNextValidFrameAccepted",
        "testDeltaBeforeReadyIsBufferedThenPlaysAndReadyAckSentOnce",
        "testReadyAckOnlyForRealBooleanAnnouncement",
        "testPreReadyBufferIsBoundedDropsOldestAndStopClearsIt",
        "testResetAfterInterruptKeepsReadyAndMicrophone",
        "testTenConversationsWithInterruptsAndAnomaliesSaveBothRoles",
        "testRealFailuresStillEndWithClearCode",
    ),
    # 024: assistant.case.updated re-reads the open chat; existing card, no auto-Start, no TTS.
    "ChatHintFoxCaseTests": (
        "testCaseFrameValidationNamesRuleAndNeverReadsPayloadOwner",
        "testTrackerSkipsDuplicateAndOlderGenerationAndRetriesAfterFailure",
        "testReadyCaseRefreshesExistingMessageAndShowsCardWithoutAutoStart",
        "testBrokenFramesAreLoggedSkippedAndVoiceContinues",
        "testForeignMessageAndRefreshErrorsAreSkippedAndRepeatRetries",
        "testLostEventStillFoundByOpeningChatAndVoiceEndRefresh",
    ),
    # 025: HintFox saved Hint plan opens the plan (never dials); questionnaire targetPhone/hintPlan.
    "HintFoxSavedPlanTests": (
        "testHintFoxEventRefreshesHintCardAndOpensSavedPlanWithoutDial",
        "testKatyaCardStaysOrdinaryWithoutAutoStart",
        "testQuestionnaireAnswersVisibleInSavedPlanAndFocusedPick",
        "testPrepareOpeningNewLegacyBrokenDuplicateStaleAndNumberChange",
        "testConfirmPayloadAndOpeningDecodeContract",
        "testOrdinaryCallUsesChosenPlanIdHashAndNumberOnlyOnTap",
        "testWrongOrExpiredPlanAndListFailureNeverBlockTheCall",
    ),
    # 026: HintFox session PhoneContext (fresh permitted location only; never blocks the voice).
    "ChatHintFoxContextFeedTests": (
        "testGrantedFreshFixIsPostedAsBarePhoneContextOfThisSession",
        "testDeniedOrRevokedPermissionSendsOnlyTimeAndTimeZone",
        "testStaleOrInvalidFixIsNeverSent",
        "testGpsAndContextErrorsNeverBlockOrStopTheVoice",
        "testAnotherSessionIdIsNeverSubstituted",
        "testRefreshCadenceExplicitUpdateAndStopOrBackgroundCancelTheTimer",
        "testLiveWiringNeverPromptsOrTracksAndLogsNoCoordinates",
    ),
    # 027: confirmed Agata/text Hint card → same saved plan → explicit pick → ordinary Call.
    "AgataSavedHintPlanTests": (
        "testConfirmedAgataCardOpensSameSavedPlanAlsoAfterHistoryReload",
        "testUnconfirmedCardKeepsConfirmButtonAndHintFoxPathUnchanged",
        "testExplicitUseHoldsExactPlanGoalAndPutsItsTargetPhoneInDialer",
        "testOrdinaryCallSendsSameToGoalIdHashInOneRequest",
        "testChosenPlanIsNeverReplacedAndMismatchesFallBackToAPlainCall",
        "testNumberChangeReleasesPlanAndPlanOnlyGoalButKeepsIndependentGoal",
        "testListOrStartFailureNeverBlocksOrRetriesAndLogsRuleNamesOnly",
    ),
    # 014: tap and talk — no spend dialog, shared monthly admission, money never stops a call.
    "ChatHintFoxDirectStartTests": (
        "testCapabilityAnnouncesDirectStartAndKeepsOwnerPilotGuard",
        "testTapStartsDirectlyWithoutConsentBudgetOrModal",
        "testOldServerPolicyAndRefusalsOpenNoNetworkOrMicrophone",
        "testMonthlyCapabilityRefreshDoesNotStopRunningConversationButWithdrawalDoes",
        "testNewTapReplacesSessionAndLateResponsesOfOldAttemptAreInert",
        "testLatePrepareOfStoppedAttemptIsReleasedAndNeverConnects",
        "testFiveLocalizationsShareKeysPlaceholdersAndMonthlyText",
        "testAgataStartHasNoRecoveryGateAndMoneyNeverStopsItsConversation",
    ),
    "ChatHintFoxTests": (
        "testHintFoxIsTheFoxAndAgataIsTheOrb",
        "testReduceMotionDisablesAnimation",
        "testStatesMapToPictures",
        "testCalmMotionRunsAndBlinks",
        "testFoxHasNoSwayBreathingOrTranslucencyInAnyState",
    ),
    "ChatVoiceButtonTests": (
        "testRightButtonWithAgataStartsRetellOnly",
        "testRightButtonWithHintFoxStartsTheHintFoxClientAndStopsIt",
        "testWithoutHintFoxVoiceTapShowsServerReasonWithoutNetworkOrMicrophone",
    ),
    # 018: DeepHint / LiveHint selection, per-tap start, same card, epochs, phone timing seam.
    "LiveHintProviderTests": (
        "testSettingsParseDefaultsDeepHintAndUnavailableLiveHintCannotActivate",
        "testClientUsesSameBearerAuthAndExactRoutes",
        "testRefusalCodesMapWithoutLeakingServerText",
        "testDeepHintProceedsOnOldPathWithoutAnyRequest",
        "testLiveHintStartSendsFreshUUIDAndRefusalsNeverFallBackOrRetry",
        "testLegacyDeepHintAndBothLiveHintFormsDecodeIntoTheSameCard",
        "testEpochGateNeverReturnsAStaleCard",
        "testStreamDropsStaleEpochBeforeDelegateAckOrVisibility",
        "testInvalidationHidesOnlyStaleLiveHintCardAndErrorKeepsCallOpen",
        "testSettingsRowShowsServerConfirmedChoiceAndFailedSaveNeverShowsLiveHint",
        "testFiveLocalizationsContainTheNewKeys",
        "testMonotonicTimingPayloadNeedsARealGuestSpeechEnd",
    ),
    "SharedHintPipelineTests": (
        "testV2SettingsContractDeepHintDefaultAndProductionOwnerPilot",
        "testV2RoutesCarryContractAndExactBodies",
        "testEveryHintCallStartsOnceAndFallsBackWithoutBlockingOnRefusal",
        "testOldServerKeepsLegacyPathsWithoutExperimentalFrames",
        "testSettingsSavesV2ChoiceOnlyOn200AndShowsRealHintLabel",
        "testFinancialAndPilotErrorCodesAreDescribedWithCode",
        "testDecodeSharedPartialFinalChoiceEmptyRussianAndUnknownVersion",
        "testRevisionGateOrdersEpochsRevisionsAndCalls",
        "testPartialToFinalUpdatesSameCardWithoutNewCardAckOrRelayout",
        "testChoiceRevisionReusesTheSamePillsAndLayout",
        "testRetainedInvalidationNeverFlickersAndStaleTailIsDroppedBeforeAck",
        "testProviderErrorShowsCodeKeepsCallAndTranslation",
        "testRenderHookMarksRealCommittedRevisionAndSendsNothingWithoutSpeechEnd",
        # 035: monotonic receiveToRenderMs frame (WebSocket receive -> iPhone render).
        "testRenderTimingRecorderBuildsKatHintFrameAndDedupsPerHintIdPhase",
        "testRenderTimingRecorderCapsSendsPerCall",
        "testCallScreenSendsReceiveToRenderMsAfterRealRenderForKatHint",
        "testTimingRecorderWaitsForLateSpeechEndAllowsNegativeAndUsesOneClock",
        "testSecondCallStreamDoesNotInheritHintIdsAndSinkSeesOnlyActualFrames",
    ),
    # 033: third Hint engine KatHint (katHint) on the v2 shared pipeline.
    "KatHintProviderTests": (
        "testSettingsParseKatHintAndFallBackToDeepHintWithoutIt",
        "testKatHintSaveAndStartSendProviderWithContractV2",
        "testSettingsShowsThirdKatHintSegmentAndSavesOnlyOn200",
        "testDecodeLongKatHintPhraseAndFallbackOptionIntoTheCard",
        "testLongKatHintCardAndFallbackWrapWithoutTruncation",
    ),
    "HintStaleTranslationTests": (
        "testNewEnglishWithoutRussianClearsPreviousRussianOnSameScreen",
        "testDelegateNilAndEmptyStringTranslationBothClearTheLabel",
        "testCollapsedTranslationNeverBringsBackOldRussian",
        "testChoiceAndSayTransitionsNeverShowAPreviousRussian",
        "testLateOrForeignFramesNeverReplaceTheCurrentPair",
        "testLateRussianOfFinishedCallIsDroppedOnUnpinnedStream",
        "testInvalidationKeepsPairNewEnglishClearsAndRestoreBringsItsOwnPair",
        "testAllCapturedMintStreamsNeverShowStaleRussian",
        "testSnapshotsOfRealInCallScreen",
    ),
}


def read_result(bundle, ref=None):
    command = ["xcrun", "xcresulttool", "get", "object", "--legacy",
               "--format", "json", "--path", bundle]
    if ref:
        command += ["--id", ref]
    return json.loads(subprocess.check_output(command, text=True))


def successful_tests(node, ancestors=()):
    found = set()
    if isinstance(node, dict):
        name = node.get("identifier", {}).get("_value") or node.get("name", {}).get("_value")
        path = ancestors + ((name,) if name else ())
        if node.get("testStatus", {}).get("_value") == "Success":
            found.add("/".join(path))
        for value in node.values():
            found.update(successful_tests(value, path))
    elif isinstance(node, list):
        for value in node:
            found.update(successful_tests(value, ancestors))
    return found


def verify(bundle):
    root = read_result(bundle)
    passed = set()
    for action in root["actions"]["_values"]:
        result = action["actionResult"]
        if result.get("status", {}).get("_value") != "succeeded":
            raise ValueError("An XCTest action did not succeed")
        ref = result.get("testsRef", {}).get("id", {}).get("_value")
        if ref:
            passed.update(successful_tests(read_result(bundle, ref)))
    for suite, methods in REQUIRED_TESTS.items():
        for method in methods:
            if not any(suite in p and method + "()" in p for p in passed):
                raise ValueError(f"Missing successful {suite}/{method}()")
    print(f"Native XCTest evidence: {len(passed)} passed tests, required URL/isolation/cards/Secretary/personality-UI/audio/recovery/secure-storage tests passed")


if __name__ == "__main__":
    verify(sys.argv[1])
