import SwiftUI
import WebKit
import VisionKit
import AVFoundation

@main
struct URLKeepApp: App {
    var body: some Scene {
        WindowGroup {
            AccountView().modifier(KeepAppearance())
        }
    }
}

struct AccountView: View {
    @Environment(\.scenePhase) private var phase
    @State private var library: Library?
    @State private var ready = false
    @State private var startupProblem: String?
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
                            guard try stored()?.libraryID == library.api.session.libraryID else {
                                await signOut(library, expired: true)
                                return
                            }
                        } catch {
                            // A Keychain that can't be read says nothing about the sign-in. The server still decides.
                        }
                        await library.activate()
                    }
                    .onChange(of: library.expired) {
                        if library.expired { Task { await signOut(library, expired: true) } }
                    }
            } else if let startupProblem {
                ContentUnavailableView {
                    Label("Can’t open your library", systemImage: "lock")
                } description: { Text(startupProblem) }
                actions: { Button("Try again") { self.startupProblem = nil } }
            } else if ready {
                ConnectionView(address: $address, message: $message) { library = Library($0) }
            } else {
                ProgressView().task {
                    // A headphone or lock screen button can start the app behind the lock screen.
                    // The library waits there untouched until the device opens.
                    while !Task.isCancelled {
                        do {
                            let session = try stored()
                            if let session = try await LibraryFiles.restoreSession(read: { session }) {
                                library = Library(session)
                            } else {
                                do {
                                    if try await SessionStore.retireUnusable() {
                                        message = "Sign in again to use the new library. Your previous sign-in has ended."
                                    }
                                } catch {
                                    message = "Couldn’t end your previous sign-in. Reopen the app online to retry or revoke it in web settings."
                                }
                            }
                            ready = true
                        } catch KeepError.locked {
                            try? await Task.sleep(for: .milliseconds(250))
                            continue
                        } catch { startupProblem = error.localizedDescription }
                        return
                    }
                }
            }
        }
    }

    // Only an unlocked device can say whether the sign-in is still there.
    private func stored() throws -> Session? {
        guard UIApplication.shared.isProtectedDataAvailable else { throw KeepError.locked }
        return try SessionStore.read()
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
        do { try await current.close(keepEdits: expired) }
        catch { message = "Couldn’t remove all downloads. Restart the app to finish cleanup." }
        let sites = WKWebsiteDataStore(forIdentifier: session.libraryID)
        await sites.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
        SiteSignIns(for: session.libraryID).end()
        if !expired {
            await Outbox.shared?.discardAll(for: session)
            do { try await current.api.client.logout(session.token) }
            catch KeepError.signIn { return }
            catch { message = "Signed out on this iPhone. Revoke the session in web settings when online." }
        }
    }
}

private struct ConnectionView: View {
    @Environment(\.pageColors) private var colors
    @AppStorage("readingStyle") private var style = ReadingStyle.standard
    @Binding var address: String
    @Binding var message: String?
    let signedIn: (Session) -> Void
    @State private var email = ""
    @State private var password = ""
    @State private var showPassword = false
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
                Brand(width: 150).padding(.top, 22).padding(.bottom, 14)
                if let server {
                    HStack {
                        Text(server.client.origin.absoluteString).lineLimit(1).truncationMode(.middle)
                        Spacer()
                        Button("Change server", systemImage: "pencil") {
                            self.server = nil
                            code = ""
                            password = ""
                            showPassword = false
                            message = nil
                            focus = .address
                        }.labelStyle(.iconOnly).frame(minWidth: 44, minHeight: 44)
                    }.font(Keep.meta).foregroundStyle(colors.muted).tint(colors.ink)
                    heading(server.info.setup_required ? "Set up your library" : redeeming ? "Set a password" : "Sign in")
                    credentials
                    if !server.info.setup_required {
                        Button(redeeming ? "Back to sign in" : "Use a setup or recovery code",
                               systemImage: redeeming ? "arrow.left" : "key") {
                            redeeming.toggle()
                            password = ""
                            showPassword = false
                            code = ""
                            message = nil
                        }.font(Keep.control.weight(.medium)).tint(colors.ink).frame(maxWidth: .infinity, minHeight: 44)
                    }
                } else {
                    VStack(alignment: .leading, spacing: 8) {
                        heading("Connect your library")
                        Text(DataScannerViewController.isSupported
                             ? "Find the server address or QR code in Settings on the web."
                             : "Find the server address in Settings on the web.")
                            .font(.callout).foregroundStyle(colors.muted)
                    }
                    VStack(alignment: .leading, spacing: 8) {
                        label("Server URL")
                        field(.address, symbol: "link") {
                            TextField("https://keep.example.com", text: $address)
                                .accessibilityLabel("Server URL")
                                .keyboardType(.URL).textContentType(.URL)
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                                .focused($focus, equals: .address).submitLabel(.go)
                                .onSubmit { Task { await connect() } }
                        }
                    }
                    action("Connect", disabled: address.isEmpty) { await connect() }
                    if DataScannerViewController.isSupported {
                        Button("Scan server QR code", systemImage: "qrcode.viewfinder") {
                            Task {
                                if await AVCaptureDevice.requestAccess(for: .video), DataScannerViewController.isAvailable {
                                    scanning = true
                                } else { message = "Camera unavailable. Enter the server URL above." }
                            }
                        }.font(Keep.control.weight(.medium)).tint(colors.ink).frame(maxWidth: .infinity, minHeight: 44)
                    }
                }
                if let message { Text(message).font(.callout).foregroundStyle(.red) }
            }
            .disabled(busy).frame(maxWidth: 480, alignment: .leading).padding(24)
        }
        .scrollDismissesKeyboard(.interactively)
        .foregroundStyle(colors.ink, colors.muted)
        .font(.body)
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
            label("Email")
            field(.email, symbol: "envelope") {
                TextField("you@example.com", text: $email).accessibilityLabel("Email")
                    .textContentType(.username).keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .focused($focus, equals: .email).submitLabel(.next).onSubmit { focus = .password }
            }
            label(redeeming ? "New password · 8+ characters" : "Password").padding(.top, 6)
            field(.password, symbol: "lock") {
                Group {
                    if showPassword {
                        TextField("Password", text: $password)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                    } else { SecureField("Password", text: $password) }
                }
                .accessibilityLabel(redeeming ? "New password" : "Password")
                .textContentType(redeeming ? .newPassword : .password)
                .focused($focus, equals: .password).submitLabel(redeeming ? .next : .go)
                .onSubmit { if redeeming { focus = .code } else { Task { await signIn() } } }
                Button { showPassword.toggle() } label: {
                    Image(systemName: showPassword ? "eye.slash" : "eye")
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .tint(colors.muted).padding(.trailing, -10)
                .accessibilityLabel(showPassword ? "Hide password" : "Show password")
            }
            if redeeming {
                label("One-time code").padding(.top, 6)
                field(.code, symbol: "key") {
                    TextField("Paste your code", text: $code).accessibilityLabel("One-time code")
                        .textContentType(.oneTimeCode).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .focused($focus, equals: .code)
                        .submitLabel(.go).onSubmit { Task { await signIn() } }
                }
            }
            action(redeeming ? "Set password and sign in" : "Sign in",
                   disabled: !canSignIn) { await signIn() }.padding(.top, 10)
        }
    }

    private func field(_ name: Field, symbol: String, @ViewBuilder content: () -> some View) -> some View {
        let shape = RoundedRectangle(cornerRadius: style.radius)
        return HStack(spacing: 10) {
            Image(systemName: symbol).font(.callout).frame(width: 20)
                .foregroundStyle(focus == name ? colors.accent : colors.muted).accessibilityHidden(true)
            content()
        }
        .padding(.horizontal, 14).frame(minHeight: 50)
        .background(colors.sunken, in: shape)
        .overlay(shape.strokeBorder(focus == name ? colors.accent : colors.line))
    }

    private var canSignIn: Bool {
        !email.isEmpty && !password.isEmpty && (!redeeming || (!code.isEmpty && password.utf16.count >= 8))
    }

    private func heading(_ text: String) -> some View {
        Text(text).font(.system(.title2, design: style.design(nil), weight: .bold)).tracking(-0.4)
    }

    private func label(_ text: String) -> some View {
        Text(text).font(Keep.meta).foregroundStyle(colors.muted)
    }

    // The one filled button on the screen. While it works it shows a spinner in place of its words.
    private func action(_ label: String, disabled: Bool, run: @escaping () async -> Void) -> some View {
        // With nothing to send yet the button is quiet, and its word stays readable.
        let quiet = disabled && !busy
        return Button { Task { await run() } } label: {
            ZStack {
                Text(label).opacity(busy ? 0 : 1)
                if busy { ProgressView().tint(colors.onAccent) }
            }
            .font(Keep.control).frame(maxWidth: .infinity, minHeight: 50)
            .foregroundStyle(quiet ? colors.faint : colors.onAccent)
            .background(quiet ? colors.accent.opacity(0.09) : colors.accent, in: RoundedRectangle(cornerRadius: style.radius))
        }
        .buttonStyle(FilledButton()).disabled(disabled)
        .accessibilityLabel(label).accessibilityValue(busy ? "Working" : "")
    }

    // Draws the label as given: the system would fade a disabled one, and this one sets its own colours.
    private struct FilledButton: ButtonStyle {
        func makeBody(configuration: Configuration) -> some View {
            configuration.label.opacity(configuration.isPressed ? 0.8 : 1)
        }
    }

    private func connect() async {
        guard !busy else { return }
        busy = true
        message = nil
        defer { busy = false }
        do {
            let input = address.trimmingCharacters(in: .whitespacesAndNewlines)
            let origin = try KeepClient.server(input.contains("://") ? input : "https://" + input)
            let connection = try await KeepClient(origin: origin).connect()
            server = connection
            redeeming = connection.info.setup_required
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
