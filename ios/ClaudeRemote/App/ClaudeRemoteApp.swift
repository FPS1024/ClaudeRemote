import SwiftUI

@main
struct ClaudeRemoteApp: App {
    @StateObject private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            RootView(model: model)
                .tint(Color.accentColor)
        }
    }
}
