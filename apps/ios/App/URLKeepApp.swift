import SwiftUI
import VisionKit
import AVFoundation

@main
struct URLKeepApp: App {
    @AppStorage("appearance") private var appearance = "System"

    var body: some Scene {
        WindowGroup {
            AccountView()
                .preferredColorScheme(appearance == "Dark" ? .dark : appearance == "Light" ? .light : nil)
                .tint(.primary)
        }
    }
}

struct AccountView: View {
    @Environment(\.scenePhase) private var phase
    @State private var library: Library?
    @State private var ready = false
    @State private var message: String?
    @State private var address = ""

    var body: some View {
        Group {
            if let library {
                LibraryView(library: library) { Task { await signOut(library) } }
                    .id(library.api.session.libraryID)
                    .task(id: phase) {
                        guard phase == .active else { return }
                        do {
                            guard try SessionStore.read()?.libraryID == library.api.session.libraryID else {
                                await signOut(library, expired: true)
                                return
                            }
                            await library.activate()
                        } catch { library.report(error) }
                    }
                    .onChange(of: library.expired) {
                        if library.expired { Task { await signOut(library, expired: true) } }
                    }
            } else if ready {
                ConnectionView(address: $address, message: $message) { library = Library($0) }
            } else {
                ProgressView().task {
                    do {
                        if let session = try SessionStore.read() { library = Library(session) }
                        else { await LibraryFiles.removeUnused() }
                    } catch { message = error.localizedDescription }
                    ready = true
                }
            }
        }
    }

    private func signOut(_ current: Library, expired: Bool = false) async {
        guard current === library else { return }
        let session = current.api.session
        do {
            if try SessionStore.read()?.libraryID == session.libraryID { try SessionStore.clear() }
        } catch { current.issue = error.localizedDescription; return }
        library = nil
        address = session.origin.absoluteString
        message = expired ? "Your session ended. Sign in again." : nil
        do { try await current.close() }
        catch { message = "Couldn’t remove all downloads. Restart the app to finish cleanup." }
        if !expired {
            do { try await current.api.client.logout(session.token) }
            catch KeepError.signIn { return }
            catch { message = "Signed out on this iPhone. Revoke the session in web settings when online." }
        }
    }
}

private struct ConnectionView: View {
    @Binding var address: String
    @Binding var message: String?
    let signedIn: (Session) -> Void
    @State private var email = ""
    @State private var password = ""
    @State private var code = ""
    @State private var redeeming = false
    @State private var busy = false
    @State private var server: (client: KeepClient, info: Instance)?
    @State private var scanning = false
    @FocusState private var focus: Field?
    private enum Field { case address, email, password, code }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                Brand(width: 144).padding(.top, 22)
                Rectangle().frame(height: 1).padding(.vertical, 6)
                if let server {
                    HStack {
                        Text(server.client.origin.absoluteString).lineLimit(1).truncationMode(.middle)
                        Spacer()
                        Button("Change") {
                            self.server = nil
                            code = ""
                            password = ""
                            message = nil
                        }.underline()
                    }.font(.footnote.monospaced())
                    Text(server.info.setup_required ? "Set up your library" : redeeming ? "Set a password" : "Sign in")
                        .font(.title2.monospaced().weight(.semibold))
                    credentials
                    if !server.info.setup_required {
                        Button(redeeming ? "Back to sign in" : "Have a setup or recovery code?") {
                            redeeming.toggle()
                            password = ""
                            code = ""
                            message = nil
                        }.font(.footnote.monospaced()).frame(minHeight: 40)
                    }
                } else {
                    Text("Connect your library").font(.title2.monospaced().weight(.semibold))
                    Text("Enter your URL Keep server address or scan the QR code in web settings.")
                        .font(.callout).foregroundStyle(.secondary)
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Server URL").font(.caption.monospaced())
                        TextField("https://keep.example.com", text: $address)
                            .keyboardType(.URL).textContentType(.URL)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                            .padding(12).border(.secondary)
                            .focused($focus, equals: .address).submitLabel(.go)
                            .onSubmit { Task { await connect() } }
                    }
                    action(busy ? "Connecting…" : "Connect", disabled: address.isEmpty) { await connect() }
                    if DataScannerViewController.isSupported {
                        Button("Scan server QR code", systemImage: "qrcode.viewfinder") {
                            Task {
                                if await AVCaptureDevice.requestAccess(for: .video), DataScannerViewController.isAvailable {
                                    scanning = true
                                } else { message = "Camera unavailable. Enter the server URL above." }
                            }
                        }.frame(maxWidth: .infinity, minHeight: 44)
                    }
                }
                if let message { Text(message).font(.callout).foregroundStyle(.red) }
                Divider()
                Text("Sign in once to read and save. Sharing from Safari sends the loaded page, including personalized text, to this server. Other apps send a link.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            .disabled(busy).frame(maxWidth: 480, alignment: .leading).padding(24)
        }
        .scrollDismissesKeyboard(.interactively)
        .font(.body.monospaced())
        .sheet(isPresented: $scanning) {
            VStack {
                Button("Cancel") { scanning = false }.padding()
                ServerScanner { value in
                    scanning = false
                    if let value, let origin = try? KeepClient.server(value) {
                        address = origin.absoluteString
                        message = nil
                    } else { message = "Couldn’t read a server URL. Type the address instead." }
                }
            }
        }
    }

    private var credentials: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Email").font(.caption.monospaced())
            TextField("you@example.com", text: $email)
                .textContentType(.username).keyboardType(.emailAddress)
                .textInputAutocapitalization(.never).autocorrectionDisabled()
                .padding(12).border(.secondary)
                .focused($focus, equals: .email).submitLabel(.next).onSubmit { focus = .password }
            Text(redeeming ? "New password · 8+ characters" : "Password").font(.caption.monospaced())
            SecureField("Password", text: $password)
                .textContentType(redeeming ? .newPassword : .password).padding(12).border(.secondary)
                .focused($focus, equals: .password).submitLabel(redeeming ? .next : .go)
                .onSubmit { if redeeming { focus = .code } else { Task { await signIn() } } }
            if redeeming {
                Text("One-time code").font(.caption.monospaced())
                TextField("Paste your code", text: $code)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .padding(12).border(.secondary).focused($focus, equals: .code)
                    .submitLabel(.go).onSubmit { Task { await signIn() } }
            }
            action(busy ? "Signing in…" : redeeming ? "Set password and sign in" : "Sign in",
                   disabled: !canSignIn) { await signIn() }.padding(.top, 8)
        }
    }

    private var canSignIn: Bool {
        !email.isEmpty && !password.isEmpty && (!redeeming || (!code.isEmpty && password.utf16.count >= 8))
    }

    private func action(_ label: String, disabled: Bool, run: @escaping () async -> Void) -> some View {
        Button { Task { await run() } } label: {
            Text(label).frame(maxWidth: .infinity, minHeight: 50)
                .foregroundStyle(Color(uiColor: .systemBackground)).background(Color.primary)
        }.disabled(disabled).opacity(disabled ? 0.55 : 1)
    }

    private func connect() async {
        guard !busy else { return }
        busy = true
        message = nil
        defer { busy = false }
        do {
            let input = address.trimmingCharacters(in: .whitespacesAndNewlines)
            let origin = try KeepClient.server(input.contains("://") ? input : "https://" + input)
            let client = KeepClient(origin: origin)
            let info = try await client.discover()
            server = (client, info)
            redeeming = info.setup_required
            focus = .email
        } catch { message = error.localizedDescription }
    }

    private func signIn() async {
        guard let server, !busy, canSignIn else { return }
        busy = true
        message = nil
        defer { busy = false }
        do {
            if redeeming {
                try await server.client.redeem(email: email, password: password, code: code)
                redeeming = false
                code = ""
            }
            let next = try await server.client.login(email: email, password: password, instance: server.info)
            do { try SessionStore.write(next) }
            catch {
                try? await server.client.logout(next.token)
                throw error
            }
            password = ""
            signedIn(next)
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
