import SwiftUI

struct XMark: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        for points: [CGPoint] in [
            [.init(x: 18.9, y: 2), .init(x: 22, y: 2), .init(x: 14.6, y: 10.48),
             .init(x: 23.3, y: 22), .init(x: 16.48, y: 22), .init(x: 11.14, y: 15.01),
             .init(x: 5.02, y: 22), .init(x: 1.9, y: 22), .init(x: 9.68, y: 13.1),
             .init(x: 1.33, y: 2), .init(x: 8.32, y: 2), .init(x: 13.15, y: 8.39)],
            [.init(x: 17.7, y: 20), .init(x: 19.6, y: 20), .init(x: 7.25, y: 3.9), .init(x: 5.24, y: 3.9)]
        ] {
            path.addLines(points)
            path.closeSubpath()
        }
        return path.applying(.init(scaleX: rect.width / 24, y: rect.height / 24))
    }
}

struct XReaderView<Actions: View>: View {
    let library: Library
    let entry: Entry
    @ViewBuilder let actions: () -> Actions
    @Environment(\.pageColors) private var colors
    @Environment(\.colorScheme) private var scheme
    @State private var thread: XThread?
    @State private var requesting = false
    @State private var requested = false
    @State private var error: String?
    @State private var preferences = false
    @State private var single = false
    @State private var outline = false
    @State private var jump: String?

    private var x: XSummary? { entry.x }
    private var busy: Bool { requesting || (entry.pending && !library.offline) }

    var body: some View {
        Group {
            if let thread, thread.version == x?.copyID {
                XDocument(library: library, entry: entry, copy: thread, single: $single, outline: $outline, jump: $jump)
                    .id(thread.version)
            } else {
                unavailable
            }
        }
        .tint(colors.accent)
        .background(colors.page.ignoresSafeArea())
        .foregroundStyle(colors.readerInk, colors.muted)
        .toolbar(.hidden, for: .navigationBar)
        .safeAreaInset(edge: .top, spacing: 0) {
            ReaderBar {
                HStack(spacing: 6) {
                    XMark().frame(width: 16, height: 16).accessibilityLabel("X")
                    if busy { ProgressView().controlSize(.small) }
                }.foregroundStyle(colors.ink)
            } actions: {
                if let thread, thread.hasOutline {
                    Button { outline = true } label: { BarIcon("list.bullet") }
                        .accessibilityLabel("Jump to post or section")
                }
                Button { preferences = true } label: { BarIcon("textformat.size") }
                    .accessibilityLabel("Reading style")
                Menu {
                    if let thread {
                        Button("Start", systemImage: "arrow.up.to.line") { single = false; jump = "start" }
                        if thread.posts.count > 1 {
                            Button("Jump to saved post", systemImage: "bookmark") { single = false; jump = x?.post_id }
                            Button(single ? "Show thread" : "Saved post only", systemImage: single ? "text.append" : "text.alignleft") {
                                single.toggle()
                                jump = x?.post_id
                            }
                        }
                        Button(x?.article == true ? "Refresh Article" : "Check for more", systemImage: "arrow.clockwise") {
                            Task { await check() }
                        }.disabled(busy)
                        Divider()
                    }
                    actions()
                } label: { BarIcon("ellipsis") }.accessibilityLabel("X reader actions")
            }
        }
        .sheet(isPresented: $preferences) {
            NavigationStack {
                Form { ReaderPreferences().card(colors) }
                    .readingForm()
                    .navigationTitle("Reading style").navigationBarTitleDisplayMode(.inline)
                    .toolbar { DoneButton { preferences = false } }
            }
            .preferredColorScheme(scheme)
            .presentationDetents([.height(530), .large])
        }
        .task(id: x?.copyID) {
            if x?.copyID != nil { await read() }
            else {
                thread = nil
                if !library.offline, !requested, x?.status == "link" || x?.status == "ready" { await check() }
            }
        }
        .onChange(of: library.syncProblem) {
            guard library.syncProblem == nil, thread == nil else { return }
            if x?.copyID != nil { Task { await read() } }
            else if !requested, x?.status == "link" || x?.status == "ready" { Task { await check() } }
        }
        .task(id: entry.pending && !library.offline) {
            guard entry.pending, !library.offline else { return }
            for _ in 0..<12 {
                do { try await Task.sleep(for: .seconds(1.8)) } catch { return }
                await library.refresh()
                if library.syncProblem != nil { return }
            }
        }
        .task(id: x?.expires_at) {
            guard let expiry = x?.expires_at else { return }
            let seconds = expiry / 1000 - Date.now.timeIntervalSince1970
            guard seconds > 0, seconds < 32 * 86400 else { return }
            do { try await Task.sleep(for: .seconds(seconds)) } catch { return }
            thread = nil
            await library.refresh()
        }
    }

    private var unavailable: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                Text(entry.title).font(.title2.bold()).foregroundStyle(colors.ink)
                if let handle = x?.handle { Text("@" + handle).font(.callout).foregroundStyle(.secondary) }
                if busy || (x?.copyID != nil && error == nil) {
                    ProgressView(busy ? "Getting the author’s posts…" : "Opening…")
                } else {
                    Text(error ?? message).font(.callout).foregroundStyle(.secondary)
                    Button("Try again", systemImage: "arrow.clockwise") {
                        Task {
                            if library.offline { await library.refresh(retryDownloads: true) }
                            else if x?.copyID != nil { await read() }
                            else { await check() }
                        }
                    }.buttonStyle(.bordered)
                }
                Link(destination: entry.bookmark.url) {
                    XOutbound().frame(minWidth: 44, minHeight: 44)
                }
            }.frame(maxWidth: 640, alignment: .leading).padding(24).frame(maxWidth: .infinity)
        }
    }

    private var message: String {
        switch x?.status {
        case "quota": "Your library is full. Free up some space, then try again."
        case "unavailable" where entry.bookmark.url.xAddress?.article == true:
            "This Article link didn’t return a public copy. Save the author’s post linking to it to try again."
        case "unavailable": "This post may be private, removed or temporarily unavailable."
        case "error": "Couldn’t get this post. Your original link is still saved."
        default: "Connect to download a copy for offline reading."
        }
    }

    private func check() async {
        guard !busy else { return }
        guard !library.offline else { error = "Connect to check for more."; return }
        requesting = true
        requested = true
        error = nil
        defer { requesting = false }
        do {
            try await library.api.refreshX(entry)
            await library.refresh()
        } catch KeepError.signIn { library.report(KeepError.signIn) }
        catch {
            self.error = error is URLError ? "Connect to download this copy." : error.localizedDescription
            if thread != nil { library.report(error) }
        }
    }

    private func read() async {
        error = nil
        do {
            if try await library.queueOfflineRead(entry) {
                error = "This copy will download when you reconnect."
                return
            }
            let copy = try await library.thread(entry)
            try Task.checkCancellation()
            thread = copy
        } catch is CancellationError {}
        catch KeepError.signIn { library.report(KeepError.signIn) }
        catch let error as URLError {
            do {
                if try await library.queueOfflineRead(entry, after: error) {
                    self.error = "This copy will download when you reconnect."
                } else { self.error = "Couldn’t open this copy. Try again." }
            } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
        }
        catch {
            self.error = error.localizedDescription
            if (error as? KeepError) == .changed || (error as? KeepError) == .unavailable { await library.refresh() }
        }
    }
}

private struct XDocument: View {
    let library: Library
    let entry: Entry
    let copy: XThread
    @Binding var single: Bool
    @Binding var outline: Bool
    @Binding var jump: String?
    @Environment(\.pageColors) private var colors
    @Environment(\.scenePhase) private var phase
    @Environment(\.colorScheme) private var scheme
    @AppStorage("readerSize") private var size = 19
    @AppStorage("typeface") private var typeface: Typeface?
    @AppStorage("readerSpacing") private var spacing = "Normal"
    @AppStorage("readingStyle") private var style = ReadingStyle.standard
    @ScaledMetric private var scale = 1.0
    @State private var position: String?
    @State private var atEnd = false
    @State private var progress = ReadingProgress()
    @State private var adding: URL?
    @State private var items = [XThread.SectionItem]()

    private var leading: CGFloat { spacing == "Tight" ? 0.20 : spacing == "Loose" ? 0.48 : 0.31 }
    private var font: Font { .system(size: CGFloat(size) * scale, design: style.design(typeface)) }
    private var saved: [Entry] { entry.saves(in: library.entries) }
    private var ids: Set<String> { Set(saved.compactMap { $0.x?.post_id }) }

    private var showsSummary: Bool { copy.hasOutline || entry.x?.article == true }
    private var refreshFailed: Bool { ["error", "quota", "unavailable"].contains(entry.x?.status ?? "") }
    private var hasHeader: Bool { showsSummary || entry.x?.partial == true || copy.earlier || refreshFailed }
    private var startID: String { hasHeader ? "start" : copy.posts.first?.id ?? "start" }

    var body: some View {
        let anchors = ids
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 18 * leading / 0.31) {
                if hasHeader { overview.id("start") }
                ForEach(single ? items.filter { $0.post.id == entry.x?.post_id } : items) { item in
                    section(item, saved: anchors.contains(item.post.id)).id(item.id)
                }
                if !single && (copy.later || !copy.branches.isEmpty) {
                    continuation.id("end")
                }
            }
            .scrollTargetLayout()
            .onGeometryChange(for: Double.self) { proxy in
                guard let viewport = proxy.bounds(of: .scrollView) else { return 0 }
                let room = proxy.size.height - viewport.height
                guard room > 0 else { return 1 }
                return (Double(min(max(viewport.minY / room, 0), 1)) * 300).rounded() / 300
            } action: { value in
                progress.fraction = value
                atEnd = value == 1
            }
            .font(font)
            .lineSpacing(CGFloat(size) * scale * leading)
            .textSelection(.enabled)
            .frame(maxWidth: 640, alignment: .leading)
            .padding(.horizontal, 22).padding(.vertical, 22)
            .frame(maxWidth: .infinity)
        }
        .scrollPosition(id: $position, anchor: .top)
        .overlay(alignment: .top) { ProgressLine(progress: progress, color: colors.accent) }
        .onAppear {
            guard items.isEmpty else { return }
            items = copy.sections
            if let place = saved.compactMap({ library.xPlaces[$0.id] }).first {
                position = items.contains(where: { $0.id == place }) ? place : place.components(separatedBy: ":").first
            }
        }
        .onChange(of: jump) {
            if let jump {
                position = jump == "start" ? startID : jump
                self.jump = nil
            }
        }
        .task(id: position) {
            do { try await Task.sleep(for: .milliseconds(450)) } catch { return }
            remember()
        }
        .onDisappear { remember() }
        .onChange(of: phase) { if phase != .active { remember() } }
        .sheet(isPresented: $outline) {
            contents.preferredColorScheme(scheme).presentationDetents([.medium, .large])
        }
        .sheet(isPresented: .init(get: { adding != nil }, set: { if !$0 { adding = nil } })) {
            NavigationStack { EditView(library: library, entry: nil, initialURL: adding) }
                .preferredColorScheme(scheme)
        }
    }

    private func remember() {
        guard !single, !items.isEmpty else { return }
        library.rememberX(atEnd || position == startID ? nil : position, in: entry)
    }

    private var overview: some View {
        VStack(alignment: .leading, spacing: 14) {
            if showsSummary {
                HStack(spacing: 8) {
                    Text(single ? "Saved post" : entry.x?.label ?? "X")
                    if !single && entry.x?.partial == true { Text("· partial") }
                    if library.threads.contains(copy.version) {
                        Image(systemName: "checkmark.icloud").accessibilityLabel("Available offline")
                    }
                    Spacer()
                    if single {
                        Button("Show thread") { single = false; jump = entry.x?.post_id }
                    } else if ids.count > 1 {
                        Button("\(ids.count) saves", systemImage: "bookmark.fill") { outline = true }
                    } else if copy.posts.count > 1, let i = copy.posts.firstIndex(where: { $0.id == entry.x?.post_id }) {
                        Button("Saved at \(i + 1)", systemImage: "bookmark.fill") { jump = entry.x?.post_id }
                    } else if copy.hasOutline {
                        Button("Contents", systemImage: "list.bullet") { outline = true }
                    }
                }.font(Keep.meta)
            } else if !copy.earlier, entry.x?.partial == true {
                Text(copy.posts.first?.preview == true ? "Preview only" : "Partial thread")
            }
            if !single, copy.earlier { Text("Earlier posts could not be retrieved.") }
            if refreshFailed {
                Text("Refresh failed. Showing your previous download.")
            }
        }.font(.callout).foregroundStyle(colors.muted)
    }

    private var contents: some View {
        let anchors = ids
        return NavigationStack {
            List {
                Button("Start", systemImage: "arrow.up.to.line") { go("start") }.card(colors)
                ForEach(items) { item in
                    switch item.kind {
                    case let .opening(headline) where copy.posts.count > 1:
                        Button {
                            go(item.id)
                        } label: {
                            HStack(alignment: .firstTextBaseline, spacing: 14) {
                                Text(String(format: "%02d", item.index + 1)).font(Keep.meta).foregroundStyle(colors.muted)
                                Text(headline ?? item.post.parts.first?.text ?? "Post \(item.index + 1)").lineLimit(2)
                                Spacer()
                                if anchors.contains(item.post.id) {
                                    Image(systemName: "bookmark.fill").accessibilityLabel("Saved here")
                                }
                            }
                        }.card(colors)
                    case let .block(block):
                        if let title = block.title {
                            Button(title) { go(item.id) }
                                .padding(.leading, block.kind == "subheading" ? 20 : 0).card(colors)
                        }
                    default: EmptyView()
                    }
                }
            }
            .readingForm()
            .navigationTitle("Jump to").navigationBarTitleDisplayMode(.inline)
            .toolbar { DoneButton { outline = false } }
        }
    }

    private func go(_ target: String) { single = false; outline = false; jump = target }

    @ViewBuilder private func section(_ item: XThread.SectionItem, saved: Bool) -> some View {
        let post = item.post
        switch item.kind {
        case let .opening(headline):
            VStack(alignment: .leading, spacing: 16) {
                if copy.posts.count > 1 {
                    HStack(spacing: 10) {
                        Text(String(format: "%02d", item.index + 1)).monospaced()
                        Rectangle().fill(colors.muted.opacity(0.3)).frame(height: 1)
                        if saved { Label("Saved here", systemImage: "bookmark.fill").fixedSize() }
                    }
                    .font(.caption.weight(.medium)).foregroundStyle(colors.muted)
                    .padding(.top, item.index > 0 && !single ? 18 : 0)
                }
                if let headline {
                    Text(headline)
                        .font(.system(size: CGFloat(size) * scale * (item.index == 0 ? 1.54 : 1.29),
                                      weight: .semibold, design: style.design(typeface)))
                        .lineSpacing(3).foregroundStyle(colors.ink).accessibilityAddTraits(.isHeader)
                }
                XByline(copy: copy, post: post)
            }
        case let .paragraph(parts): XText(parts: parts)
        case .attachments: XAttachments(copy: copy, post: post)
        case let .block(block): XBlockView(copy: copy, post: post, block: block, font: font)
        case .closing:
            VStack(alignment: .leading, spacing: 18) {
                if post.preview {
                    Link(destination: post.url) {
                        HStack {
                            Text("Preview only")
                            XOutbound()
                        }.font(.callout).frame(minHeight: 44)
                    }
                }
                if let quote = post.quote {
                    XQuote(copy: copy, post: quote)
                } else if post.quote_missing == true {
                    Text("Quoted post unavailable").font(.callout).foregroundStyle(colors.muted)
                }
                if let link = XThread.link(post.parts.compactMap(\.article).first) {
                    Button("Save linked article · \(link.host ?? "")", systemImage: "plus") { adding = link }
                        .font(.callout.weight(.medium)).buttonStyle(.bordered)
                }
            }
        }
    }

    private var continuation: some View {
        VStack(alignment: .leading, spacing: 16) {
            if copy.branches.isEmpty {
                Text("More posts may be available on X.")
            } else {
                Text("The author replied in more than one direction.")
                ForEach(Array(copy.branches.enumerated()), id: \.offset) { index, id in
                    Link("Branch \(index + 1) on X ↗", destination: URL(string: "https://x.com/i/status")!.appending(path: id))
                }
            }
        }.font(.callout).foregroundStyle(colors.muted)
    }
}

private struct XText: View {
    let parts: [XThread.Part]

    var body: some View {
        Text(attributed).fixedSize(horizontal: false, vertical: true)
    }

    private var attributed: AttributedString {
        var text = AttributedString()
        for part in parts {
            var run = AttributedString(part.text)
            var intent: InlinePresentationIntent = []
            if part.bold == true { intent.insert(.stronglyEmphasized) }
            if part.italic == true { intent.insert(.emphasized) }
            if part.strike == true { intent.insert(.strikethrough) }
            if part.code == true { intent.insert(.code) }
            if !intent.isEmpty { run.inlinePresentationIntent = intent }
            if let url = XThread.link(part.href) {
                run.link = url
                run.underlineStyle = .single
            }
            text.append(run)
        }
        return text
    }
}

private struct XOutbound: View {
    var body: some View {
        HStack(alignment: .top, spacing: 2) {
            XMark().frame(width: 17, height: 17)
            Image(systemName: "arrow.up.right").font(.system(size: 10, weight: .semibold))
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("View on X")
    }
}

private struct XByline: View {
    let copy: XThread
    let post: XThread.Post
    @Environment(\.pageColors) private var colors
    @State private var avatar: UIImage?

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            if let by = post.reposted_by {
                Link("Reposted by @\(by)", destination: URL(string: "https://x.com")!.appending(path: by))
                    .font(.caption)
            }
            HStack(spacing: 10) {
                Link(destination: post.profile) {
                    HStack(spacing: 10) {
                        if let avatar {
                            Image(uiImage: avatar).resizable().scaledToFill().frame(width: 36, height: 36).clipShape(Circle())
                        } else {
                            XMark().frame(width: 20, height: 20).frame(width: 36, height: 36)
                                .background(colors.sunken, in: Circle())
                        }
                        VStack(alignment: .leading, spacing: 2) {
                            Text(post.name).font(.subheadline.weight(.semibold)).foregroundStyle(colors.ink).lineLimit(2)
                            Text("@" + post.handle).font(.caption).lineLimit(1)
                        }
                    }
                }
                Spacer(minLength: 0)
                Link(destination: post.url) {
                    VStack(alignment: .trailing, spacing: 3) {
                        if let date = try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(post.published) {
                            Text(date, format: .dateTime.month(.abbreviated).day().year())
                        }
                        XOutbound()
                    }.font(.caption).fixedSize(horizontal: true, vertical: true)
                    .frame(minWidth: 44, minHeight: 44, alignment: .trailing)
                    .contentShape(Rectangle())
                }
            }
        }
        .tint(colors.muted).lineSpacing(1)
        .task(id: post.avatar) {
            if let data = copy.image(post.avatar) { avatar = await downsample(data, side: 120) }
        }
    }
}

private struct XBlockView: View {
    let copy: XThread
    let post: XThread.Post
    let block: XThread.Block
    let font: Font
    @Environment(\.pageColors) private var colors
    @AppStorage("readerSize") private var size = 19
    @AppStorage("typeface") private var typeface: Typeface?
    @AppStorage("readingStyle") private var style = ReadingStyle.standard
    @ScaledMetric private var scale = 1.0

    var body: some View {
        let text = XText(parts: block.parts)
        switch block.kind {
        case "heading", "subheading":
            text.font(.system(size: CGFloat(size) * scale * (block.kind == "heading" ? 1.3 : 1.12),
                              weight: .semibold, design: style.design(typeface)))
                .lineSpacing(3).foregroundStyle(colors.ink).padding(.top, 12).accessibilityAddTraits(.isHeader)
        case "list", "number":
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(block.kind == "list" ? "•" : "\(block.number ?? 1).").monospacedDigit().foregroundStyle(colors.muted)
                text
            }
            .padding(.leading, CGFloat(min(max(0, block.depth ?? 0), 5)) * 18)
            .accessibilityElement(children: .combine)
        case "quote":
            text.italic().padding(.leading, 16)
                .overlay(alignment: .leading) { Rectangle().fill(colors.accent.opacity(0.5)).frame(width: 3) }
        case "code":
            ScrollView(.horizontal) {
                text.font(font.monospaced()).fixedSize().padding(14)
            }.background(colors.sunken, in: RoundedRectangle(cornerRadius: 6))
        case "divider": Divider().padding(.vertical, 8)
        case "media":
            if let image = block.image { XPhoto(copy: copy, post: post, media: image) }
        case "embed":
            Link(destination: XThread.link(block.parts.first?.href) ?? post.url) {
                HStack {
                    Text(block.parts.first?.href == nil ? "Attachment" : "Embedded post")
                    XOutbound()
                }.font(.callout).padding(14).background(colors.sunken)
            }
        default: text
        }
    }
}

private struct XQuote: View {
    let copy: XThread
    let post: XThread.Post
    @State private var expanded = false
    @Environment(\.pageColors) private var colors
    @AppStorage("readingStyle") private var style = ReadingStyle.standard

    var body: some View {
        let long = post.parts.reduce(0) { $0 + $1.text.count } > 280 || !(post.blocks ?? []).isEmpty
        VStack(alignment: .leading, spacing: 14) {
            XByline(copy: copy, post: post)
            if let headline = post.headline { Text(headline).bold() }
            if !post.parts.isEmpty {
                XText(parts: post.parts).lineLimit(long && !expanded ? 4 : nil)
            }
            if !long || expanded {
                XAttachments(copy: copy, post: post)
                ForEach(Array((post.blocks ?? []).enumerated()), id: \.offset) { _, block in
                    XBlockView(copy: copy, post: post, block: block, font: .callout)
                }
            }
            if long {
                Button { expanded.toggle() } label: {
                    Image(systemName: expanded ? "chevron.up" : "chevron.down")
                        .font(.body.weight(.medium))
                        .foregroundStyle(colors.muted)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(expanded ? "Collapse quote" : "Expand quote")
                .padding(.vertical, -10)
            }
        }
        .font(.callout).lineSpacing(3).padding(15)
        .background(colors.sunken, in: RoundedRectangle(cornerRadius: style.radius))
        .overlay(RoundedRectangle(cornerRadius: style.radius).stroke(colors.muted.opacity(0.3)))
        .accessibilityElement(children: .contain).accessibilityLabel("Quoted post by @\(post.handle)")
    }
}

private struct XAttachments: View {
    let copy: XThread
    let post: XThread.Post

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(post.media.enumerated()), id: \.offset) { _, media in
                XPhoto(copy: copy, post: post, media: media)
            }
            if let poll = post.poll {
                Text("Poll at download").font(.footnote).foregroundStyle(.secondary)
                ForEach(Array(poll.enumerated()), id: \.offset) { _, option in
                    HStack {
                        Text(option.label)
                        Spacer()
                        Text("\(option.votes) votes").monospacedDigit()
                    }.font(.callout)
                }
            }
        }
    }
}

private struct XPhoto: View {
    let copy: XThread
    let post: XThread.Post
    let media: XThread.Media
    @State private var image: UIImage?
    @State private var revealed = false
    @State private var zoomed = false
    @State private var missing = false
    @Environment(\.pageColors) private var colors
    @AppStorage("readingStyle") private var style = ReadingStyle.standard

    var body: some View {
        if post.sensitive && !revealed {
            Button("Show sensitive media", systemImage: "eye") { revealed = true }
                .font(.callout).buttonStyle(.bordered)
        } else if missing || copy.images[media.url] == nil {
            Link(destination: post.url) {
                HStack {
                    Image(systemName: "photo").accessibilityHidden(true)
                    Text(media.alt.isEmpty ? "Image not downloaded" : media.alt)
                    XOutbound()
                }.font(.callout).padding(14)
            }.background(colors.sunken)
        } else {
            Group {
                if media.video {
                    Link(destination: post.url) {
                        picture.overlay {
                            Label("Play on X", systemImage: "play.fill").font(.callout.bold()).padding(12)
                                .foregroundStyle(.white).background(.black.opacity(0.72), in: Capsule())
                        }
                    }
                } else {
                    Button { zoomed = true } label: { picture }
                        .buttonStyle(.plain)
                        .accessibilityLabel(media.alt.isEmpty ? "Enlarge image" : media.alt)
                }
            }
            .task(id: media.url) {
                guard let data = copy.image(media.url) else { missing = true; return }
                image = await downsample(data, side: 2400)
                missing = image == nil
            }
            .fullScreenCover(isPresented: $zoomed) {
                if let image { PhotoViewer(image: image, alt: media.alt) }
            }
        }
    }

    private var picture: some View {
        Color.clear.aspectRatio(max(0.25, min(5, media.width / max(1, media.height))), contentMode: .fit)
            .frame(maxWidth: .infinity)
            .background(colors.sunken)
            .overlay {
                if let image { Image(uiImage: image).resizable().scaledToFit() }
                else { ProgressView() }
            }
            .clipShape(RoundedRectangle(cornerRadius: style.radius))
    }
}
