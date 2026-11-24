---
name: Chat voice iOS compatibility
description: Owner decision on Orb packaging and minimum OS for the native chat voice screen
---

Keep the application minimum at iOS 15. Vendor metasidd/Orb source with its original
MIT license and author attribution rather than adding its Swift package. Use Orb only
inside an iOS 17 availability branch; on iOS 15–16 use an independent pulsing SwiftUI circle.

**Why:** the owner explicitly chose this approach rather than dropping iOS 15–16
support when the upstream package's newer platform/toolchain requirement was identified.

**How to apply:** do not raise the app's deployment target or add the Orb package as a
shortcut. Check availability of every vendored declaration, not only the calling view.
Native compilation and rendering still require Mac/Xcode validation.

Voice capture needs its own wall-clock health check and bounded recovery after
hardware configuration changes; a successful engine start is not proof that input
buffers keep arriving. Do not drive the only timeout from audio callbacks.

**Why:** the owner's iPhone started the engine, then iOS stopped it after changing
the hardware format. The UI kept saying Listening because the stopped input could
never run its callback-based timeout. Drivers also frequently use car Bluetooth,
so a fixed built-in speaker/microphone assumption is not an acceptable boundary.

**How to apply:** scope observers to the owned engine, stop recovery on ownership
loss/phone audio/background, discard incomplete input, cap recovery attempts, and
surface missing buffers as an error. Verify AirPods/car routes on actual hardware;
offline notification tests do not establish Bluetooth or CarPlay compatibility.

Do not assume a SwiftUI accessibility environment value is writable just because
it can be read. For render fixtures requiring a forced accessibility state, use
a narrowly scoped optional override that defaults to the real system value;
keep the actual UIHostingController render test.

**Why:** the Mac SDK rejected a Reduce Motion environment assignment at test
compilation; all Python source checks had passed, so they could not establish
native readiness.

**How to apply:** preserve system accessibility behavior in normal app use and
require native compilation and relevant XCTest after fixture fixes, not just source
checks; use the owner's current build/check policy in replit.md.

For SwiftUI render tests, assert actual image output rather than requiring
UIKit subviews or a specific private layer hierarchy. Use a transparent
negative control so an opaque snapshot background cannot count as artwork.

**Why:** Mac's SwiftUI renderer produced visible Orb pixels with zero UIKit
subviews in every tested state; a hierarchy assertion falsely failed real rendering.

**How to apply:** host in a fixture window, preserve/restore the previous key
window, inspect a defined pixel format and retain native screenshot evidence.
Native execution is still necessary to validate the snapshot test itself.

When embedding SwiftUI in UIKit, test loading the complete parent controller,
not only rendering the SwiftUI child. Activate constraints between parent and
child only after their views share an ancestor; complete child containment after
insertion.

**Why:** a full green native suite exercised Orb rendering but never loaded the
voice controller; a cross-view constraint then threw NSGenericException on the
owner's iPhone before microphone startup. Standalone rendering was false evidence
for screen-entry readiness.

**How to apply:** include an offline load/layout fixture for new screen entry
points, with API transport rejecting requests and no view appearance/audio start.
Do not equate a compile or child-only snapshot with a successful navigation check.

Resolve SDK delegate/concurrent-capture warnings at the ownership boundary,
not with warning suppression or by changing the app's Swift mode. Transfer
value snapshots to the UI actor and keep actor-state access there.

**Why:** the accepted native build exposed new location-delegate and microphone
callback warnings before physical audio testing; a passing gate alone did not
establish safe concurrent ownership.

**How to apply:** preserve recording-generation guards and short-lived ownership;
verify the exact warnings disappeared in both fresh native gate and AppDev logs.

Before a generic Simulator build, check that binary dependencies support every
requested architecture. On the owner's Apple Silicon Mac, an arm64-only build
can be selected with invocation-scoped flags without changing project settings.

**Why:** a full native gate passed on arm64, while generic AppDev additionally
requested x86_64 and failed to link Twilio's reported arm64-only simulator slice.

**How to apply:** inspect the currently resolved package/slices and host first;
do not assume future versions have the same limitation or exclude architectures
globally. Keep Simulator build success separate from physical iPhone validation.

Voice mode must use the same conversation, brain and tools as text chat, not a
separate history. The owner chose ElevenLabs Flash v2.5, NOT Multilingual v2 or
OpenAI mini-TTS. The owner selected Sarah for Dev. Only explicitly authorized
samples/tests may be run; a voice choice is not permission for automatic paid conversations.
Voice chat is owner-only, with a $5/day TTS ceiling; notify the owner by email
when it stops, and keep text chat working.

The owner approved preparing an owner-only voice pilot on the published
talkhint.app server before the next iPhone build. Do not keep treating the
Dev server as the intended real-device target, or bypass the Dev client's
origin guard to redirect it to production.

**Why:** the owner said their working connectivity uses the published domain
and explicitly chose server preparation for Publish before native testing.

**How to apply:** publish/verify the server first, then prepare an explicit
matching native production-owner delta. This does not authorize automatic
installation, microphone capture, paid probes, wider-user rollout or Katya changes.

After publishing, the owner chose **«Обновить обычное TalkHint»**, not another
separate Dev application. Keep the existing app identity and its data; do not
give Claude another AppDev build as the default phone delivery.

**Why:** multiple app copies and repeated build/check stages confused the owner
and made delivery take hours.

**How to apply:** send one scoped GitHub delta atop the accepted Mac history,
normal TalkHint scheme connected to the verified published backend. Reuse
dependency/build caches and passing checks of unchanged code; do one final
set of native checks for the completed changed tree under replit.md, not one after
each small edit.

A voice "yes" is not a Secretary launch authorization. Only the current task
card's explicit native button/review flow may start the call; an old readback
does not substitute for that button.

**Why:** these are the owner's voice-mode boundaries; choosing the provider is
not approval to choose a voice for them, change the brain or run extra paid tests.

**How to apply:** keep Realtime speech-to-speech distinct from TTS: direct Realtime
generates the answer with its own model. Preserve unavailable features honestly
and keep the approval path closed while no real speech playback is available.

Acoustic echo cancellation is not proof that loudspeaker playback cannot trigger
chat voice activity. Validate the playback-specific interruption gate against real
microphone levels; keep an explicit tap-to-stop independent of that gate.

**Why:** device diagnostics showed the assistant's own speaker output repeatedly
triggered interruption even with voice processing enabled.

**How to apply:** distinguish output-owned capture from ordinary listening, discard
unqualified input rather than sending it to STT, and keep diagnostics metadata-only.

## Chat dictation decision

Use on-device dictation with a fallback after Stop. The dictated text remains an
editable draft; neither partial words nor the Stop action sends a chat message.

**Why:** the owner explicitly chose “Локальная с резервом после Stop” while
approving the chat-usability work. Avoid a new paid streaming recognizer.

**How to apply:** require local-only recognition while listening. If unavailable
or unsuccessful, use the existing batch recognizer only after Stop; cancellation
or an owner/conversation change must not apply a late result.
