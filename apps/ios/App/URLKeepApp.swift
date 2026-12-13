import SwiftUI
import VisionKit
import AVFoundation

@main
struct URLKeepApp: App {
    var body: some Scene {
        WindowGroup { AccountView() }
    }
}

struct AccountView: View {
    @Environment(\.scenePhase) private var phase
    @State private var session: Session?
    @State private var email = ""
    @State private var password = ""
    @State private var busy = false
    @State private var message: String?
    @State private var address = ""
    @State private var client: KeepClient?
    @State private var scanning = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                Brand()
                Divider()
                if let session {
                    Label("Ready to save", systemImage: "checkmark.circle")
                        .font(.headline.monospaced())
                    Text(session.origin.absoluteString).bold()
                    Text(session.user.email).foregroundStyle(.secondary)
                    Text("Tap Share in Safari or another app, then choose URL Keep. Saving starts immediately.")
                    Label("Pin to Favorites", systemImage: "star").font(.headline.monospaced())
                    Text("In the share sheet, swipe to More in the app row. Tap Edit, add URL Keep to Favorites and drag it to the front.")
                    Divider()
                    Link("Open reading list ↗", destination: session.origin)
                        .underline()
                    Button("Sign out") { Task { await signOut(session) } }
                        .frame(minHeight: 44)
                } else if let client {
                    Text(client.origin.absoluteString).font(.headline.monospaced())
                    Button("Change server") {
                        self.client = nil
                        password = ""
                        message = nil
                    }
                    Text("Save from your iPhone").font(.title3.monospaced().weight(.semibold))
                    Text("Sign in once to save articles from the share sheet.")
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Email").font(.caption.monospaced())
                        TextField("you@example.com", text: $email)
                            .textContentType(.username).keyboardType(.emailAddress)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                            .padding(12).border(.secondary)
                    }
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Password").font(.caption.monospaced())
                        SecureField("Password", text: $password)
                            .textContentType(.password).padding(12).border(.secondary)
                            .onSubmit { Task { await signIn() } }
                    }
                    Button { Task { await signIn() } } label: {
                        Text(busy ? "Signing in…" : "Sign in")
                            .frame(maxWidth: .infinity, minHeight: 48)
                            .foregroundStyle(Color(uiColor: .systemBackground))
                            .background(Color.primary)
                    }
                    .disabled(email.isEmpty || password.isEmpty)
                } else {
                    Text("Connect your library").font(.title3.monospaced().weight(.semibold))
                    Text("Enter the address you use to open URL Keep in your browser.")
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Server URL").font(.caption.monospaced())
                        TextField("https://keep.example.com", text: $address)
                            .keyboardType(.URL).textContentType(.URL)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                            .padding(12).border(.secondary)
                            .onSubmit { Task { await connect() } }
                    }
                    Button { Task { await connect() } } label: {
                        Text(busy ? "Connecting…" : "Connect")
                            .frame(maxWidth: .infinity, minHeight: 48)
                            .foregroundStyle(Color(uiColor: .systemBackground))
                            .background(Color.primary)
                    }.disabled(address.isEmpty)
                    if DataScannerViewController.isSupported {
                        Button("Scan setup QR code", systemImage: "qrcode.viewfinder") {
                            Task {
                                if await AVCaptureDevice.requestAccess(for: .video), DataScannerViewController.isAvailable {
                                    scanning = true
                                } else { message = "Camera unavailable. Enter the server URL above." }
                            }
                        }
                    }
                }
                if let message { Text(message).font(.callout.monospaced()) }
                Text("Safari sends the loaded page, including personalized text, to this server. Its operator can read saved articles. Other apps send a link.")
                    .font(.footnote.monospaced()).foregroundStyle(.secondary)
            }
            .disabled(busy)
            .frame(maxWidth: 480, alignment: .leading)
            .padding(24)
        }
        .font(.body.monospaced()).tint(.primary)
        .sheet(isPresented: $scanning) {
            VStack {
                Button("Cancel") { scanning = false }.padding()
                ServerScanner { value in
                    scanning = false
                    if let value, let origin = try? KeepClient.server(value) {
                        address = origin.absoluteString
                        message = "Check the address, then tap Connect."
                    } else { message = "Couldn’t read a server URL. Type the address instead." }
                }
            }
        }
        .onChange(of: phase, initial: true) {
            if phase == .active && !busy {
                do { session = try SessionStore.read() }
                catch { message = error.localizedDescription }
            }
        }
    }

    private func connect() async {
        guard !busy else { return }
        busy = true
        message = nil
        defer { busy = false }
        do {
            let origin = try KeepClient.server(address)
            let instance = try await KeepClient(origin: origin).discover()
            client = KeepClient(origin: origin, captureBytes: instance.limits.capture_bytes)
        } catch { message = error.localizedDescription }
    }

    private func signIn() async {
        guard let client, !busy, !email.isEmpty, !password.isEmpty else { return }
        busy = true
        message = nil
        defer { busy = false }
        do {
            let next = try await client.login(email: email, password: password)
            do { try SessionStore.write(next) }
            catch {
                try? await client.logout(next.token)
                throw error
            }
            password = ""
            session = next
        } catch { message = error.localizedDescription }
    }

    private func signOut(_ current: Session) async {
        busy = true
        message = nil
        defer { busy = false }
        do {
            try SessionStore.clear()
            session = nil
            client = nil
            address = current.origin.absoluteString
            do { try await KeepClient(origin: current.origin).logout(current.token) }
            catch KeepError.signIn { return }
            catch { message = "Signed out locally. Revoke this session in web settings." }
        } catch { message = error.localizedDescription }
    }
}

private struct ServerScanner: UIViewControllerRepresentable {
    let completion: (String?) -> Void

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        var finish: ((String?) -> Void)?
        func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem],
                         allItems: [RecognizedItem]) {
            for case .barcode(let code) in addedItems {
                guard let text = code.payloadStringValue else { continue }
                dataScanner.stopScanning()
                finish?(text)
                finish = nil
                return
            }
        }
    }

    func makeCoordinator() -> Coordinator {
        let coordinator = Coordinator()
        coordinator.finish = completion
        return coordinator
    }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])],
                                                recognizesMultipleItems: false)
        scanner.delegate = context.coordinator
        Task { @MainActor in
            do { try scanner.startScanning() } catch { completion(nil) }
        }
        return scanner
    }

    func updateUIViewController(_ controller: DataScannerViewController, context: Context) {}
}
