import SwiftUI

struct SetupView: View {
    @EnvironmentObject private var store: ServerStore
    let canCancel: Bool
    @State private var urlText = ""
    @FocusState private var urlFocused: Bool

    var body: some View {
        ZStack {
            Color(hex: "#0B0814").ignoresSafeArea()
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    Text("Veena")
                        .font(.system(size: 34, weight: .bold))
                        .foregroundStyle(Color(hex: "#F5F3FF"))
                    Text("Connect to your Veena server")
                        .font(.system(size: 16))
                        .foregroundStyle(Color(hex: "#FFB38A"))
                        .padding(.top, 6)
                        .padding(.bottom, 24)

                    TextField("https://veena.example.ts.net", text: $urlText)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .submitLabel(.go)
                        .onSubmit { connect() }
                        .focused($urlFocused)
                        .disabled(store.connecting)
                        .foregroundStyle(Color(hex: "#F5F3FF"))
                        .padding(.horizontal, 16)
                        .padding(.vertical, 14)
                        .background(
                            RoundedRectangle(cornerRadius: 14, style: .continuous)
                                .fill(Color(hex: "#171224"))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                                        .stroke(Color(hex: "#3A3153"), lineWidth: 1)
                                )
                        )

                    if let error = store.setupError {
                        Text(error)
                            .font(.system(size: 13))
                            .foregroundStyle(Color(hex: "#FFB38A"))
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.top, 10)
                    }

                    Button(action: connect) {
                        HStack(spacing: 8) {
                            if store.connecting {
                                ProgressView()
                                    .tint(.white)
                            }
                            Text(store.connecting ? "Checking server…" : "Connect")
                                .font(.system(size: 16, weight: .semibold))
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 14)
                        .background(
                            LinearGradient(
                                colors: [Color(hex: "#FF9A3D"), Color(hex: "#FF3D8B"), Color(hex: "#7B5CFF")],
                                startPoint: .leading,
                                endPoint: .trailing
                            ),
                            in: RoundedRectangle(cornerRadius: 14, style: .continuous)
                        )
                        .foregroundStyle(.white)
                    }
                    .buttonStyle(.plain)
                    .disabled(store.connecting)
                    .opacity(store.connecting ? 0.75 : 1)
                    .padding(.top, 18)

                    if canCancel {
                        Button("Cancel") {
                            store.cancelSetup()
                        }
                        .font(.system(size: 15, weight: .medium))
                        .foregroundStyle(Color(hex: "#C9C2E3"))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                        .padding(.top, 6)
                    }

                    Text("Use the address of your self-hosted Veena website, for example http://192.168.1.50:8899 on your local network or https://your-pi.your-tailnet.ts.net with Tailscale. The app checks the server before it saves the address.\n\nIf the server asks for a sign-in, enter your user name and password on the next screen. The admin account starts without a password and sets one under More → Server settings. You can also switch user there.\n\nYou do not need a server to use Veena locally on one device: the browser extension runs fully in the browser, and the desktop app starts its own local server on the computer.")
                        .font(.footnote)
                        .foregroundStyle(Color(hex: "#9A93B5"))
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, 20)

                    if !store.recentServers.isEmpty {
                        Text("Saved servers")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(Color(hex: "#FFB38A"))
                            .textCase(.uppercase)
                            .padding(.top, 26)
                            .padding(.bottom, 8)
                        VStack(spacing: 8) {
                            ForEach(store.recentServers, id: \.self) { server in
                                Button {
                                    urlText = server
                                    connect()
                                } label: {
                                    HStack {
                                        Text(server == store.serverURL ? "✓  \(server)" : server)
                                            .font(.system(size: 14))
                                            .foregroundStyle(Color(hex: "#F5F3FF"))
                                            .lineLimit(1)
                                            .truncationMode(.middle)
                                        Spacer()
                                    }
                                    .padding(.horizontal, 14)
                                    .padding(.vertical, 12)
                                    .background(
                                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                                            .fill(Color(hex: "#171224"))
                                            .overlay(
                                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                                    .stroke(Color(hex: "#2B2440"), lineWidth: 1)
                                            )
                                    )
                                }
                                .buttonStyle(.plain)
                                .disabled(store.connecting)
                            }
                        }
                    }
                }
                .padding(.horizontal, 28)
                .padding(.vertical, 32)
                .frame(maxWidth: 560, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .onAppear {
            if urlText.isEmpty {
                urlText = store.serverURL
            }
        }
    }

    private func connect() {
        guard !store.connecting else { return }
        urlFocused = false
        Task {
            await store.connect(raw: urlText)
        }
    }
}
