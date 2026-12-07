import SwiftUI

struct RootView: View {
    @ObservedObject var model: AppModel
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        ZStack {
            Color(.systemBackground)
                .ignoresSafeArea()

            if model.hasEverAuthenticated {
                ConsoleView(model: model)
                    .transition(.opacity)
            } else {
                ConnectView(model: model)
                    .transition(.opacity)
            }
        }
        .animation(.easeInOut(duration: 0.2), value: model.hasEverAuthenticated)
        .onAppear {
            model.start()
            model.handleScenePhase(active: scenePhase == .active)
        }
        .onChange(of: scenePhase) { phase in
            model.handleScenePhase(active: phase == .active)
        }
    }
}
