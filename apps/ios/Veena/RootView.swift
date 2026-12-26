import SwiftUI

extension Color {
    init(hex: String) {
        let cleaned = hex.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: "#", with: "")
        var value: UInt64 = 0
        Scanner(string: cleaned).scanHexInt64(&value)
        let red = Double((value >> 16) & 0xFF) / 255.0
        let green = Double((value >> 8) & 0xFF) / 255.0
        let blue = Double(value & 0xFF) / 255.0
        self.init(red: red, green: green, blue: blue)
    }
}

struct RootView: View {
    @EnvironmentObject private var store: ServerStore

    var body: some View {
        ZStack {
            Color(hex: "#0B0814").ignoresSafeArea()
            if store.serverURL.isEmpty {
                SetupView(canCancel: false)
            } else {
                PlayerScreen(url: store.serverURL)
                    .id("\(store.serverURL)#\(store.reloadToken)")
                    .ignoresSafeArea()
                    .fullScreenCover(isPresented: $store.showingSetup) {
                        SetupView(canCancel: true)
                    }
            }
        }
        .preferredColorScheme(.dark)
    }
}
