import SwiftUI
import WebKit

struct SettingsView: View {
    @Bindable var library: Library
    let signOut: () -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.pageColors) private var colors
    @State private var signingOut = false
    @State private var clearing = false
    @State private var forgetting = false
    @State private var forgotten = false

    var body: some View {
        Form {
            Section("Account") {
                Text(library.api.session.user.email).textSelection(.enabled)
                LabeledContent("Server", value: library.api.session.origin.absoluteString)
                    .font(.subheadline).textSelection(.enabled)
                Button("Sign out", role: .destructive) {
                    Task {
                        await library.checkOutbox()
                        signingOut = true
                    }
                }
            }.listRowBackground(colors.panel)
            Section("Reading") {
                ReaderPreferences()
            }.listRowBackground(colors.panel)
            Section {
                Picker("Download", selection: $library.policy) {
                    ForEach(DownloadPolicy.allCases, id: \.self) { policy in
                        Text(policy == .all ? "All items" : policy.rawValue).tag(policy)
                    }
                }
                HStack {
                    if library.downloading { ProgressView().controlSize(.small) }
                    LabeledContent("Articles", value: "\(library.articles.count) of \(library.entries.filter { $0.readable != nil }.count)")
                }
                let copies = Set(library.entries.compactMap { $0.x?.copyID })
                if !copies.isEmpty {
                    LabeledContent("X posts and Articles", value: "\(library.threads.intersection(copies).count) of \(copies.count)")
                }
                if library.capabilities.narration {
                    LabeledContent("Recordings", value: "\(library.recordings.count) of \(library.entries.filter { $0.narration != nil }.count)")
                }
                if let error = library.downloadError {
                    Text(error).font(.footnote)
                    Button("Retry downloads") { Task { await library.refresh(retryDownloads: true) } }
                }
                if !library.articles.isEmpty || !library.threads.isEmpty || !library.recordings.isEmpty || library.downloading {
                    Button("Clear downloads", role: .destructive) { clearing = true }
                }
            } header: { Text("Downloads") } footer: {
                Text("Articles and X reads share the download limit. Opened items stay on this device. X copies include available photos and need a refresh within 30 days. Videos open on X.")
            }
            .listRowBackground(colors.panel)
            Section("Save from other apps") {
                Label("Tap Share, then URL Keep.", systemImage: "square.and.arrow.up")
                Text("For one-tap access, swipe to More in the app row, tap Edit, and move URL Keep to the top of Favorites.")
                Text("Safari shares the loaded page with your server. From other apps, URL Keep opens the link on this iPhone and sends the page it loads. Saves made offline wait on this iPhone until the app is back online.")
                    .foregroundStyle(.secondary)
                Button("Forget website sign-ins", role: .destructive) {
                    forgetting = true
                    KeepAppearance.store.set(true, forKey: KeepAppearance.forgetSites)
                    Task {
                        let sites = WKWebsiteDataStore(forIdentifier: library.api.session.libraryID)
                        await sites.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
                        SiteSignIns(for: library.api.session.libraryID).forget()
                        library.outbox?.keep(trail: nil, for: library.api.session)
                        forgotten = true
                        forgetting = false
                    }
                }.disabled(forgetting)
                Text(forgotten ? "Reader sign-ins cleared. The share sheet clears its sign-ins the next time it opens a page." :
                     "After a publisher sign-in in the reader, URL Keep opens that site’s shared articles itself to save them whole. The sign-in also serves the share sheet. It stays on this iPhone.")
                    .foregroundStyle(.secondary)
            }.font(.callout).listRowBackground(colors.panel)
            if library.capabilities.narration {
                Section("Narration") {
                    Text("Available recordings download with saved articles for offline listening. Headphones mark a recording saved on this device. Generating new audio sends the article text to your server’s narration provider.")
                        .font(.callout)
                }.listRowBackground(colors.panel)
            }
        }
        .readingForm()
        .navigationTitle("Settings").navigationBarTitleDisplayMode(.inline)
        .toolbar { Button("Done") { dismiss() } }
        .confirmationDialog("Remove this library from your iPhone?", isPresented: $signingOut, titleVisibility: .visible) {
            Button("Sign out", role: .destructive) { signOut() }
        } message: {
            let unsent = library.waiting == 0 ? "" :
                "\(library.waiting) unsent \(library.waiting == 1 ? "page" : "pages") will be deleted. "
            Text(unsent + "Downloads and reading positions will be removed. Your server keeps your saves.")
        }
        .confirmationDialog("Remove all downloads?", isPresented: $clearing, titleVisibility: .visible) {
            Button("Clear downloads", role: .destructive) { Task { await library.clearDownloads() } }
        } message: { Text("Automatic downloads will switch to When opened. Your saves and reading positions stay intact.") }
    }
}

private struct ReadingForm: ViewModifier {
    @Environment(\.pageColors) private var colors

    func body(content: Content) -> some View {
        content.scrollContentBackground(.hidden)
            .background(colors.page.ignoresSafeArea())
            .tint(.primary)
            .toolbarBackground(colors.page, for: .navigationBar)
    }
}

extension View {
    func readingForm() -> some View { modifier(ReadingForm()) }
}

struct ReaderPreferences: View {
    @AppStorage("appearance", store: KeepAppearance.store) private var mode = "System"
    @AppStorage("palette", store: KeepAppearance.store) private var palette = Palette.standard
    @AppStorage("readingStyle") private var style = ReadingStyle.standard
    @AppStorage("readerSize") private var size = 19
    @AppStorage("typeface") private var typeface: Typeface?
    @AppStorage("readerSpacing") private var spacing = "Normal"

    @Environment(\.dynamicTypeSize) private var typeSize

    private var selected: Typeface { typeface ?? style.typeface }

    private var styleSelection: Binding<ReadingStyle> {
        Binding(get: { style }, set: { choice in
            style = choice
            typeface = choice.typeface
        })
    }

    // A menu draws titles in the system font, in its options and in its closed row, so a typeface is shown as an image.
    @ViewBuilder private func drawn(_ text: String, _ face: Typeface) -> some View {
        if typeSize.isAccessibilitySize {
            Text(text)
        } else {
            Image(uiImage: typeImage(text, face, typeSize)).accessibilityLabel(text)
        }
    }

    // A name is too wide for a menu to draw at full size, so an option is a sample of its typeface beside the name.
    @ViewBuilder private func sampled(_ text: String, _ face: Typeface) -> some View {
        if typeSize.isAccessibilitySize {
            Text(text)
        } else {
            Label { Text(text) } icon: { Image(uiImage: typeImage("Aa", face, typeSize)) }
        }
    }

    var body: some View {
        MenuRow("Style", selection: styleSelection) {
            ForEach(ReadingStyle.allCases, id: \.self) { sampled($0.rawValue, $0.typeface).tag($0) }
        } current: {
            drawn(style.rawValue, style.typeface)
        }
        MenuRow("Mode", selection: $mode) {
            Label("System", systemImage: "circle.lefthalf.filled").tag("System")
            Label("Light", systemImage: "sun.max").tag("Light")
            Label("Dark", systemImage: "moon").tag("Dark")
        } current: {
            Text(mode)
        }
        PalettePicker(selection: $palette, style: style, face: selected)
        MenuRow("Typeface", selection: Binding(get: { selected }, set: { typeface = $0 })) {
            ForEach(Typeface.allCases, id: \.self) { sampled($0.rawValue, $0).tag($0) }
        } current: {
            drawn(selected.rawValue, selected)
        }
        Stepper("Text size · \(size)", value: $size, in: 15...28).tint(nil)
        Picker("Line spacing", selection: $spacing) {
            ForEach(["Tight", "Normal", "Loose"], id: \.self) { Text($0) }
        }
        Button("Reset typography") { size = 19; typeface = style.typeface; spacing = "Normal" }
            .disabled(size == 19 && selected == style.typeface && spacing == "Normal")
    }
}

// A menu row whose closed label is given apart from its options. Before iOS 18 the selected option stands in for it.
private struct MenuRow<Value: Hashable, Options: View, Current: View>: View {
    private let title: LocalizedStringKey
    @Binding private var selection: Value
    private let options: Options
    private let current: Current

    init(_ title: LocalizedStringKey, selection: Binding<Value>,
         @ViewBuilder options: () -> Options, @ViewBuilder current: () -> Current) {
        self.title = title
        _selection = selection
        self.options = options()
        self.current = current()
    }

    var body: some View {
        if #available(iOS 18, *) {
            Picker(title, selection: $selection) { options } currentValueLabel: { current }
        } else {
            Picker(title, selection: $selection) { options }
        }
    }
}

// Text drawn in a typeface at body size. Every image has the same height and baseline whatever its typeface,
// so one sits level with the next.
private func typeImage(_ text: String, _ face: Typeface, _ typeSize: DynamicTypeSize) -> UIImage {
    let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(typeSize))
    let body = UIFont.preferredFont(forTextStyle: .body, compatibleWith: traits)
    func font(_ face: Typeface) -> UIFont {
        let design: UIFontDescriptor.SystemDesign = face == .mono ? .monospaced : face == .serif ? .serif : .default
        return UIFont(descriptor: body.fontDescriptor.withDesign(design) ?? body.fontDescriptor, size: 0)
    }
    let fonts = Typeface.allCases.map(font)
    let ascent = fonts.map(\.ascender).max() ?? 0
    let descent = fonts.map { -$0.descender }.max() ?? 0
    let line = NSAttributedString(string: text, attributes: [.font: font(face)])
    let canvas = CGSize(width: ceil(line.size().width), height: ceil(ascent + descent))
    return UIGraphicsImageRenderer(size: canvas).image { _ in
        line.draw(with: CGRect(x: 0, y: ascent, width: 0, height: 0), options: [], context: nil)
    }.withRenderingMode(.alwaysTemplate)
}

private struct PalettePicker: View {
    @Binding var selection: Palette
    let style: ReadingStyle
    let face: Typeface
    @Environment(\.pageColors) private var colors
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        if typeSize.isAccessibilitySize {
            Picker("Palette", selection: $selection) {
                ForEach(Palette.allCases, id: \.self) { Text($0.rawValue) }
            }
        } else {
            HStack(spacing: 9) {
                ForEach(Palette.allCases, id: \.self) { palette in
                    let selected = selection == palette
                    let outline = RoundedRectangle(cornerRadius: style.radius)
                    Button { selection = palette } label: {
                        VStack(spacing: 8) {
                            HStack(spacing: 0) {
                                sample(palette.colors(.light))
                                sample(palette.colors(.dark))
                            }
                            .clipShape(outline)
                            .overlay(outline.strokeBorder(colors.ink.opacity(0.15)))
                            .overlay {
                                if selected { outline.inset(by: -3).stroke(colors.accent, lineWidth: 2) }
                            }
                            Text(palette.rawValue).font(.caption)
                                .fontWeight(selected ? .semibold : .regular)
                                .foregroundStyle(selected ? colors.ink : colors.muted)
                                .lineLimit(1).minimumScaleFactor(0.7)
                        }.frame(maxWidth: .infinity).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(palette.rawValue)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
            .padding(.vertical, 6)
            .accessibilityElement(children: .contain).accessibilityLabel("Palette")
        }
    }

    private func sample(_ colors: PageColors) -> some View {
        VStack(spacing: 5) {
            Text("Aa").font(.system(size: 17, weight: .semibold, design: face.design))
                .lineLimit(1).minimumScaleFactor(0.7).foregroundStyle(colors.ink)
            Rectangle().fill(colors.accent).frame(width: 16, height: 2)
        }.frame(maxWidth: .infinity, minHeight: 48).background(colors.page)
    }
}

struct EditView: View {
    @Environment(\.pageColors) private var colors
    let library: Library
    let entry: Entry?
    var initialURL: URL? = nil
    @Environment(\.dismiss) private var dismiss
    @State private var title = ""
    @State private var address = ""
    @State private var saving = false
    @State private var problem: String?
    @FocusState private var focused: Bool

    private var clean: String { title.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var page: SharedPage? {
        let value = address.trimmingCharacters(in: .whitespacesAndNewlines)
        if value.contains(where: \.isWhitespace) {
            guard let page = ShareInput.fromText(value) else { return nil }
            return SharedPage(page.url, title: clean)
        }
        guard !value.isEmpty, let url = URL(string: value.contains("://") ? value : "https://" + value) else { return nil }
        return SharedPage(url, title: clean)
    }

    var body: some View {
        Form {
            if let entry {
                Text(entry.bookmark.url.absoluteString).font(.footnote.monospaced()).foregroundStyle(.secondary).lineLimit(3)
                    .listRowBackground(colors.panel)
            } else {
                Section("URL") {
                    TextField("https://example.com", text: $address)
                        .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .focused($focused)
                }.listRowBackground(colors.panel)
            }
            Section(entry == nil ? "Title (optional)" : "Title") {
                if entry != nil {
                    TextField("Title", text: $title, axis: .vertical).focused($focused)
                } else {
                    TextField("Use the page title", text: $title, axis: .vertical)
                }
                if clean.utf16.count > 300 { Text("Use 300 characters or fewer.").foregroundStyle(.red) }
            }.listRowBackground(colors.panel)
            if let problem { Text(problem).foregroundStyle(.red).listRowBackground(colors.panel) }
        }
        .readingForm()
        .navigationTitle(entry == nil ? "Add link" : "Rename").navigationBarTitleDisplayMode(.inline)
        .onAppear {
            title = entry?.title ?? ""
            address = initialURL?.absoluteString ?? ""
            focused = initialURL == nil
        }
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(saving) }
            ToolbarItem(placement: .confirmationAction) {
                Button("Save") { Task { await save() } }
                    .disabled(saving || clean.utf16.count > 300 || (entry != nil ? clean.isEmpty : page == nil))
            }
        }
        .interactiveDismissDisabled(saving)
    }

    private func save() async {
        guard !saving else { return }
        saving = true
        defer { saving = false }
        do {
            if let entry {
                try await library.api.rename(entry, to: clean)
            } else if let page {
                let result = try await library.api.client.save(page, token: library.api.session.token)
                library.notice = page.url.xAddress != nil ? "Saved to X" : result.message
            }
            dismiss()
            await library.refresh()
        } catch KeepError.signIn { library.report(KeepError.signIn) }
        catch { problem = error.localizedDescription }
    }
}
