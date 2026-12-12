import SwiftUI
import WebKit

/// The portal page with the bar underneath. Tap Launcher to go back to the launcher; press and hold
/// it to reload the page or change the portal's address.
struct PortalView: View {
    @ObservedObject var portal: Portal
    @State private var editing = false
    @State private var draft = ""

    var body: some View {
        VStack(spacing: 0) {
            ZStack(alignment: .top) {
                WebView(webView: portal.webView)
                if portal.isLoading {
                    ProgressView(value: portal.progress)
                        .progressViewStyle(.linear)
                        .tint(Theme.orange)
                }
            }
            Rectangle().fill(Theme.line).frame(height: 1)
            HStack {
                Spacer()
                Button { portal.goHome() } label: {
                    VStack(spacing: 3) {
                        Image(systemName: "square.grid.2x2")
                            .font(.system(size: 21, weight: .medium))
                            .foregroundStyle(Theme.teal)
                        Text("Launcher")
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(Theme.text)
                    }
                    .frame(width: 120, height: 50)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityHint("Press and hold for more options")
                .contextMenu {
                    Button { portal.reload() } label: { Label("Reload this page", systemImage: "arrow.clockwise") }
                    Button {
                        draft = portal.address
                        editing = true
                    } label: { Label("Change portal address", systemImage: "link") }
                }
                Spacer()
            }
            .background(Theme.bar.ignoresSafeArea(edges: .bottom))
        }
        .background(Theme.background.ignoresSafeArea())
        .alert("Portal address", isPresented: $editing) {
            TextField("example.com", text: $draft)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button("Save") { if portal.setAddress(draft) { portal.goHome() } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("The address you sign in at, like example.com.")
        }
    }
}

struct WebView: UIViewRepresentable {
    let webView: WKWebView
    func makeUIView(context: Context) -> WKWebView { webView }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

/// First launch, when the app was built without an address.
struct SetupView: View {
    @ObservedObject var portal: Portal
    @State private var address = ""
    @State private var invalid = false

    var body: some View {
        VStack(spacing: 16) {
            Spacer()
            ZStack {
                Rectangle().stroke(Theme.teal, lineWidth: 3).frame(width: 50, height: 50).rotationEffect(.degrees(45))
                Circle().stroke(Theme.teal, lineWidth: 3).frame(width: 26, height: 26)
                Circle().fill(Theme.orange).frame(width: 10, height: 10)
            }
            .frame(width: 84, height: 84)
            Text("Connect to your portal")
                .font(.title2.weight(.semibold))
                .foregroundStyle(Theme.text)
            Text("Enter the address you sign in at, like example.com.")
                .font(.subheadline)
                .foregroundStyle(Theme.text2)
                .multilineTextAlignment(.center)
            TextField("example.com", text: $address)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.go)
                .onSubmit(connect)
                .foregroundStyle(Theme.text)
                .padding(14)
                .background(RoundedRectangle(cornerRadius: 12).fill(Theme.field))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(invalid ? Theme.orange : Theme.line, lineWidth: 1))
            if invalid {
                Text("That doesn’t look like an address.")
                    .font(.footnote)
                    .foregroundStyle(Theme.orange)
            }
            Button(action: connect) {
                Text("Continue")
                    .font(.headline)
                    .foregroundStyle(Theme.background)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 14)
                    .background(RoundedRectangle(cornerRadius: 12).fill(Theme.teal))
            }
            .buttonStyle(.plain)
            Spacer()
            Spacer()
        }
        .padding(.horizontal, 28)
        .frame(maxWidth: 460)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.background.ignoresSafeArea())
    }

    private func connect() {
        invalid = !portal.setAddress(address)
        if !invalid { portal.goHome() }
    }
}
