import SwiftUI

// A new install opens in the Classic style with the Graphite palette, in the system's light or dark.
enum ReadingStyle: String, CaseIterable {
    case classic = "Classic", press = "Press", calm = "Calm"

    static let standard = ReadingStyle.classic

    var typeface: Typeface {
        switch self {
        case .classic: .mono
        case .press: .serif
        case .calm: .sans
        }
    }

    var radius: CGFloat { self == .classic ? 0 : self == .press ? 2 : 12 }

    func design(_ face: Typeface?) -> Font.Design { (face ?? typeface).design }
}

enum Typeface: String, CaseIterable {
    case mono = "Mono", serif = "Serif", sans = "Sans"

    var design: Font.Design {
        switch self {
        case .mono: .monospaced
        case .serif: .serif
        case .sans: .default
        }
    }
}

enum Palette: String, CaseIterable {
    case graphite = "Graphite", paper = "Paper", sage = "Sage", atlantic = "Atlantic", plum = "Plum"

    static let standard = Palette.graphite

    // Match the web reader, including Graphite's distinct audio tint.
    func colors(_ scheme: ColorScheme) -> PageColors {
        let dark = scheme == .dark
        switch self {
        case .graphite:
            return dark ? PageColors(0x24262b, 0xf1f2f4, 0xb0b3bb, 0xc2c8d2, audio: 0x75b6ff, readerInk: 0xe0e1e4)
                        : PageColors(0xfafaf9, 0x252930, 0x63666d, 0x363d47, audio: 0x0969da)
        case .paper:
            return dark ? PageColors(0x292724, 0xe9e1d4, 0xbdb3a4, 0xe0ab91)
                        : PageColors(0xfaf7ef, 0x26231f, 0x70675c, 0x91412c)
        case .sage:
            return dark ? PageColors(0x202d2b, 0xdce9e4, 0xa9c1b8, 0xa8d5c1)
                        : PageColors(0xf2f6f2, 0x213934, 0x526c64, 0x326958)
        case .atlantic:
            return dark ? PageColors(0x101c2b, 0xdae7f3, 0x9eb5cb, 0x87c3fc)
                        : PageColors(0xedf4fb, 0x142b40, 0x4b647c, 0x155ca6)
        case .plum:
            return dark ? PageColors(0x271a26, 0xf0dfe8, 0xc7a8bb, 0xf1a3c7)
                        : PageColors(0xfaf0f3, 0x351f31, 0x72576b, 0x923664)
        }
    }
}

struct PageColors {
    let page, ink, readerInk, muted, accent, audio: Color
    var panel: Color { ink.opacity(0.045) }

    init(_ page: Int, _ ink: Int, _ muted: Int, _ accent: Int, audio: Int? = nil, readerInk: Int? = nil) {
        func rgb(_ value: Int) -> Color {
            Color(.sRGB, red: Double(value >> 16) / 255,
                  green: Double((value >> 8) & 255) / 255, blue: Double(value & 255) / 255)
        }
        self.page = rgb(page)
        self.ink = rgb(ink)
        self.readerInk = rgb(readerInk ?? ink)
        self.muted = rgb(muted)
        self.accent = rgb(accent)
        self.audio = rgb(audio ?? accent)
    }
}

extension EnvironmentValues {
    @Entry var pageColors = Palette.standard.colors(.light)
}

struct KeepAppearance: ViewModifier {
    // What follows the user into the share sheet: the mode, the palette, and a request to forget
    // the sites they signed in to there. Only the share sheet holds those, so only it can remove them.
    static let forgetSites = "forgetWebsiteSignIns"
    static let store: UserDefaults = {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "URLKeepAppGroup") as? String,
              FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) != nil,
              let shared = UserDefaults(suiteName: group) else { return .standard }
        return shared
    }()

    @AppStorage("appearance", store: store) private var mode = "System"
    @AppStorage("palette", store: store) private var palette = Palette.standard
    @Environment(\.colorScheme) private var system

    func body(content: Content) -> some View {
        let scheme: ColorScheme? = mode == "Dark" ? .dark : mode == "Light" ? .light : nil
        let colors = palette.colors(scheme ?? system)
        content
            .environment(\.pageColors, colors)
            .preferredColorScheme(scheme)
            .tint(colors.accent)
            .background(colors.page.ignoresSafeArea())
    }
}
