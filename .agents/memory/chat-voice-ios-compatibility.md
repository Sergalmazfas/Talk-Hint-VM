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
