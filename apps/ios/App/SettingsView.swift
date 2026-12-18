import SwiftUI
import WebKit

struct SettingsView: View {
    @Bindable var library: Library
    let signOut: () -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.pageColors) private var colors
    @AppStorage("compactList") private var compactList = false
    @AppStorage(KeepAppearance.hapticsKey, store: KeepAppearance.store) private var haptics = true
    @State private var signingOut = false
    @State private var clearing = false
    @State private var forgetting = false
    @State private var forgotten = false

    // A section's label, with whatever needs explaining kept behind a tip.
    private func head(_ title: String, tip: String? = nil) -> some View {
        HStack(spacing: 2) {
            Text(title).groupLabel(colors)
            if let tip { InfoTip(tip) }
        }
    }

    // How many of a kind are on this iPhone.
    private func count(_ title: String, _ here: Int, of all: Int, tip: String? = nil) -> some View {
        HStack(spacing: 2) {
            Text(title)
            if let tip { InfoTip(tip) }
            Spacer()
            Text("\(here) of \(all)").foregroundStyle(.secondary).monospacedDigit()
        }.accessibilityElement(children: .combine)
    }

    var body: some View {
        Form {
            Section {
                ReaderPreferences()
                Toggle(isOn: $compactList) {
                    Text("Compact list").frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                        .onTapGesture { compactList.toggle() }
                }.tint(colors.accent)
                Toggle("Haptic feedback", isOn: $haptics).tint(colors.accent)
            } header: { head("Appearance") }.card(colors)
            Section {
                MenuRow("Download", selection: $library.policy) {
                    ForEach(DownloadPolicy.allCases, id: \.self) { policy in
                        Text(policy == .all ? "All items" : policy.rawValue).tag(policy)
                    }
                } current: {
                    Text(library.policy == .all ? "All items" : library.policy.rawValue)
                }
                HStack {
                    if library.downloading { ProgressView().controlSize(.small) }
                    count("Articles", library.downloadedArticles, of: library.rows.articleCount)
                }
                let copies = library.rows.threadCopies
                if !copies.isEmpty {
                    count("X posts and Articles", library.threads.intersection(copies).count, of: copies.count)
                }
                if library.capabilities.narration {
                    count("Recordings", library.downloadedRecordings, of: library.rows.recordingCount,
                          tip: "Available recordings download with saved articles for offline listening. Headphones mark a recording saved on this device. Generating new audio sends the article text to your server’s narration provider.")
                }
                if let error = library.downloadError {
                    Text(error).font(.footnote).foregroundStyle(.secondary)
                    Button("Retry downloads") { Task { await library.refresh(retryDownloads: true) } }.tint(colors.ink)
                }
                if !library.articles.isEmpty || !library.threads.isEmpty || !library.recordings.isEmpty || library.downloading {
                    Button("Clear downloads", role: .destructive) { clearing = true }
                }
            } header: {
                head("Downloads", tip: "Articles and X reads share the download limit. Opened items stay on this device. X copies include available photos and need a refresh within 30 days. Videos open on X.")
            }.card(colors)
            Section {
                HStack(spacing: 2) {
                    Label("Tap Share, then URL Keep", systemImage: "square.and.arrow.up")
                    Spacer()
                    InfoTip("For one-tap access, swipe to More in the app row, tap Edit, and move URL Keep to the top of Favorites.\n\nSafari shares the loaded page with your server. From other apps, URL Keep opens the link on this iPhone and sends the page it loads. Saves made offline wait on this iPhone until the app is back online.")
                }
                HStack(spacing: 2) {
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
                    }.buttonStyle(.borderless).disabled(forgetting)
                    Spacer()
                    if forgetting { ProgressView().controlSize(.small) }
                    else if forgotten { Image(systemName: "checkmark").foregroundStyle(.secondary).accessibilityLabel("Cleared") }
                    InfoTip("After a publisher sign-in in the reader, URL Keep opens that site’s shared articles itself to save them whole. The sign-in also serves the share sheet. It stays on this iPhone.\n\nForgetting clears the reader’s sign-ins now. The share sheet clears its sign-ins the next time it opens a page.")
                }
            } header: { head("Save from other apps") }.card(colors)
            Section {
                Text(library.api.session.user.email).textSelection(.enabled)
                LabeledContent("Server") {
                    Text(library.api.session.origin.absoluteString).foregroundStyle(.secondary).textSelection(.enabled)
                }
            } header: { head("Account") }.card(colors)
            Section {
                Button("Sign out", role: .destructive) {
                    Task {
                        await library.checkOutbox()
                        signingOut = true
                    }
                }
            }.card(colors)
        }
        .readingForm()
        .navigationTitle("Settings").navigationBarTitleDisplayMode(.inline)
        .toolbar { DoneButton { dismiss() } }
        .confirmationDialog("Remove this library from your iPhone?", isPresented: $signingOut, titleVisibility: .visible) {
            Button("Sign out", role: .destructive) { signOut() }
        } message: {
            let unsent = library.waiting == 0 ? "" :
                "\(library.waiting) unsent \(library.waiting == 1 ? "change" : "changes") will be deleted. "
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
        // Cards are raised from a sunken sheet. A row's value and its chevron are quieter than its name.
        // The system draws those and the lines between rows, and only its own colours follow a change
        // of mode or palette made on this very sheet, so they are the system's secondary and separator.
        content.scrollContentBackground(.hidden)
            .background(colors.sunken.ignoresSafeArea())
            .tint(.secondary)
            .toolbarBackground(colors.sunken, for: .navigationBar)
    }
}

extension View {
    func readingForm() -> some View { modifier(ReadingForm()) }

    /// A form's rows as one raised card.
    func card(_ colors: PageColors) -> some View { listRowBackground(colors.raised) }
}

/// The button that closes a sheet: the one confirming action on it.
struct DoneButton: ToolbarContent {
    let action: () -> Void

    var body: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) { Words(action: action) }.flat()
    }

    private struct Words: View {
        let action: () -> Void
        @Environment(\.pageColors) private var colors

        var body: some View { Button("Done", action: action).fontWeight(.semibold).tint(colors.accent) }
    }
}

extension ToolbarContent {
    /// The system sets a bar's buttons on glass. This app draws its own flat on the page.
    @ToolbarContentBuilder
    func flat() -> some ToolbarContent {
        if #available(iOS 26.0, *) { sharedBackgroundVisibility(.hidden) } else { self }
    }
}

/// An explanation kept off the page until it is asked for.
struct InfoTip: View {
    private let text: String
    @State private var shown = false
    @Environment(\.pageColors) private var colors

    init(_ text: String) { self.text = text }

    var body: some View {
        Button { shown = true } label: {
            Image(systemName: "info.circle").font(.footnote).foregroundStyle(colors.faint)
                .frame(width: 32, height: 32).contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .textCase(nil)
        .accessibilityLabel("More information")
        .popover(isPresented: $shown) {
            Text(text).font(.footnote).textCase(nil).tracking(0)
                .foregroundStyle(colors.ink).multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .padding(16).frame(width: 300)
                .presentationCompactAdaptation(.popover)
                .presentationBackground(colors.raised)
        }
    }
}

struct ReaderPreferencesSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.pageColors) private var colors

    var body: some View {
        NavigationStack {
            Form { ReaderPreferences().card(colors) }
                .readingForm()
                .navigationTitle("Reading style").navigationBarTitleDisplayMode(.inline)
                .toolbar { DoneButton { dismiss() } }
        }
        .tint(colors.accent)
        .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.height(530), .large])
    }
}

struct ReaderPreferences: View {
    @AppStorage("appearance", store: KeepAppearance.store) private var mode = "System"
    @AppStorage("palette", store: KeepAppearance.store) private var palette = Palette.standard
    @AppStorage("readingStyle") private var style = ReadingStyle.standard
    @AppStorage("readerSize") private var size = 19
    @AppStorage("typeface") private var typeface: Typeface?
    @AppStorage("readerSpacing") private var spacing = "Normal"

    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.pageColors) private var colors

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
        HStack(spacing: 14) {
            Text("Text size")
            Spacer()
            Text("\(size)").foregroundStyle(.secondary).monospacedDigit()
            HStack(spacing: 0) {
                Button { size -= 1 } label: { Image(systemName: "minus").frame(width: 46, height: 44).contentShape(Rectangle()) }
                    .accessibilityLabel("Smaller text")
                    .disabled(size <= 15)
                colors.strongLine.frame(width: 1, height: 16)
                Button { size += 1 } label: { Image(systemName: "plus").frame(width: 46, height: 44).contentShape(Rectangle()) }
                    .accessibilityLabel("Larger text")
                    .disabled(size >= 28)
            }
            .font(.subheadline.weight(.medium)).buttonStyle(.borderless).tint(colors.ink)
            .background(colors.sunken, in: RoundedRectangle(cornerRadius: style.radius))
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Text size").accessibilityValue("\(size)")
        .accessibilityAdjustableAction { direction in
            size = min(28, max(15, size + (direction == .increment ? 1 : -1)))
        }
        MenuRow("Line spacing", selection: $spacing) {
            ForEach(["Tight", "Normal", "Loose"], id: \.self) { Text($0) }
        } current: {
            Text(spacing)
        }
        if size != 19 || selected != style.typeface || spacing != "Normal" {
            Button("Reset typography") { size = 19; typeface = style.typeface; spacing = "Normal" }.tint(colors.ink)
        }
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
    @Environment(\.colorScheme) private var scheme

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
                            let sample = palette.colors(scheme)
                            Text("Aa").font(.system(size: 20, weight: .semibold, design: face.design))
                                .foregroundStyle(sample.accent)
                                .frame(maxWidth: .infinity, minHeight: 44)
                                .background(sample.page, in: outline)
                                .overlay(outline.strokeBorder(colors.ink.opacity(0.16)))
                                .overlay {
                                    if selected { outline.inset(by: -3).stroke(colors.ink, lineWidth: 2) }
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
            .keepFeedback(.selection, trigger: selection)
            .accessibilityElement(children: .contain).accessibilityLabel("Palette")
        }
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
    @State private var customTitle = false
    private enum Field { case address, title }
    @FocusState private var focused: Field?

    private var clean: String { title.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var canSave: Bool {
        !saving && clean.utf16.count <= 300 && (entry != nil ? !clean.isEmpty : page != nil)
    }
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
            if entry == nil {
                Section {
                    HStack(spacing: 10) {
                        Image(systemName: "link").foregroundStyle(colors.muted).accessibilityHidden(true)
                        TextField("https://example.com", text: $address)
                            .accessibilityLabel("URL")
                            .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                            .focused($focused, equals: .address).tint(colors.accent)
                            .submitLabel(.go)
                            .onSubmit {
                                if canSave { Task { await save() } }
                                else { focused = nil }
                            }
                        if !address.isEmpty {
                            Button { address = ""; focused = .address } label: {
                                Image(systemName: "xmark.circle.fill").foregroundStyle(colors.faint)
                                    .frame(width: 44, height: 44).contentShape(Rectangle())
                            }.buttonStyle(.borderless).accessibilityLabel("Clear URL")
                        }
                    }
                    if !customTitle {
                        Button("Add title", systemImage: "pencil") { customTitle = true }
                            .font(Keep.control).tint(colors.ink)
                    }
                } footer: {
                    if !address.isEmpty && page == nil && focused != .address {
                        Text("Enter a valid web address.").foregroundStyle(.red)
                    } else if library.offline {
                        Text("We’ll send the link when you’re back online.")
                    }
                }.card(colors)
            }
            if entry != nil || customTitle {
                Section {
                    TextField(entry == nil ? "Use the page title" : "Title", text: $title, axis: .vertical)
                        .accessibilityLabel("Title").focused($focused, equals: .title).tint(colors.accent)
                        .onAppear { focused = .title }
                    if clean.utf16.count > 300 { Text("Use 300 characters or fewer.").foregroundStyle(.red) }
                } header: {
                    Text(entry == nil ? "Title (optional)" : "Title").groupLabel(colors)
                } footer: {
                    if let entry { Text(entry.bookmark.url.absoluteString).lineLimit(3).textSelection(.enabled) }
                }.card(colors)
            }
            if let problem { Text(problem).foregroundStyle(.red).card(colors) }
        }
        .readingForm()
        .navigationTitle(entry == nil ? "Add link" : "Rename").navigationBarTitleDisplayMode(.inline)
        .onAppear {
            title = entry?.title ?? ""
            address = initialURL?.absoluteString ?? ""
            if entry == nil && initialURL == nil { focused = .address }
        }
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button { dismiss() } label: { Image(systemName: "xmark") }
                    .accessibilityLabel("Cancel").tint(colors.ink).disabled(saving)
            }.flat()
            ToolbarItem(placement: .topBarTrailing) {
                Button { Task { await save() } } label: {
                    if saving { ProgressView() }
                    else { Image(systemName: "checkmark.circle.fill").font(.title).symbolRenderingMode(.palette)
                        .foregroundStyle(colors.onAccent, canSave ? colors.accent : colors.faint.opacity(0.4)) }
                }
                .keyboardShortcut(.defaultAction).accessibilityLabel("Save").disabled(!canSave)
            }.flat()
        }
        .interactiveDismissDisabled(saving)
    }

    private func save() async {
        guard canSave else { return }
        saving = true
        defer { saving = false }
        do {
            if let entry {
                try await library.edit([entry], title: clean)
            } else if let page {
                try library.add(page)
            }
            dismiss()
        } catch KeepError.signIn { library.report(KeepError.signIn) }
        catch { problem = error.localizedDescription }
    }
}
