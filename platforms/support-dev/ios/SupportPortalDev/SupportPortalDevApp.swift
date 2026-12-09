import SwiftUI

@main
struct SupportPortalDevApp: App {
    private let configuration = try? AppConfiguration.load()
    var body: some Scene {
        WindowGroup {
            if let configuration {
                PortalContainer(configuration: configuration)
            } else {
                VStack(spacing: 18) {
                    Image(systemName: "network.badge.shield.half.filled").font(.largeTitle)
                    Text("Support connection required").font(.title2)
                    Text("Install a build configured for its reviewed Support environment.")
                        .multilineTextAlignment(.center).foregroundColor(.secondary)
                }.padding(32)
            }
        }
    }
}

struct PortalContainer: View {
    let configuration: AppConfiguration
    @Environment(\.scenePhase) private var scenePhase
    @State private var reloadToken = 0
    @State private var resumeToken = 0
    @State private var errorMessage: String? = nil

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if let errorMessage {
                    Text(errorMessage).font(.footnote).padding(8)
                        .frame(maxWidth: .infinity).background(Color.orange.opacity(0.15))
                }
                SupportWebView(configuration: configuration, reloadToken: reloadToken,
                               resumeToken: resumeToken, errorMessage: $errorMessage)
            }
            .navigationTitle(configuration.displayName).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .navigationBarTrailing) {
                    Button { reloadToken += 1 } label: { Image(systemName: "arrow.clockwise") }
                        .accessibilityLabel("Reload Support")
                }
            }
            .onChange(of: scenePhase) { phase in
                // Preserve form and timer state. Focus asks the shared frontend to refresh its own state.
                if phase == .active { resumeToken += 1 }
            }
        }
    }
}
