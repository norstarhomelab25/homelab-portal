import SwiftUI

@main
struct PortalApp: App {
    var body: some Scene {
        WindowGroup {
            RootView()
                .preferredColorScheme(.dark)
        }
    }
}

/// The setup screen until the app knows the portal's address, then the portal itself.
struct RootView: View {
    @StateObject private var portal = Portal()

    var body: some View {
        if portal.home == nil {
            SetupView(portal: portal)
        } else {
            PortalView(portal: portal)
        }
    }
}

/// The portal's own colors, so the bar matches the pages above it.
enum Theme {
    static let background = Color(hex: 0x0D1216)
    static let bar = Color(hex: 0x11171C)
    static let field = Color(hex: 0x161E24)
    static let line = Color(hex: 0x2C3943)
    static let text = Color(hex: 0xE4ECF0)
    static let text2 = Color(hex: 0xA3B3BC)
    static let teal = Color(hex: 0x4CC9F0)
    static let orange = Color(hex: 0xFF9D42)
}

extension Color {
    init(hex: UInt32) {
        self.init(.sRGB,
                  red: Double((hex >> 16) & 0xFF) / 255,
                  green: Double((hex >> 8) & 0xFF) / 255,
                  blue: Double(hex & 0xFF) / 255,
                  opacity: 1)
    }
}
