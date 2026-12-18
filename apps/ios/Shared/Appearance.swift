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

    // The web app's values, in the same order: page, raised, sunken, ink, muted, faint, accent.
    private var values: (light: [Int], dark: [Int]) {
        switch self {
        case .graphite: ([0xfcfcfb, 0xffffff, 0xf1f1ef, 0x111317, 0x50545b, 0x686c74, 0x0a5fd0],
                         [0x0e0f11, 0x18191d, 0x09090b, 0xf4f5f6, 0xa3a7ae, 0x7f838b, 0x5aa2ff])
        case .paper: ([0xfbf8f1, 0xfffdf9, 0xf2ede2, 0x1d1915, 0x5c5449, 0x72695c, 0xb8431f],
                      [0x141210, 0x1f1c18, 0x0d0b0a, 0xf3ede2, 0xaea494, 0x8d8476, 0xf0975f])
        case .sage: ([0xf4f8f4, 0xffffff, 0xe8efe8, 0x0f1c18, 0x4a5c54, 0x5e6e66, 0x11775a],
                     [0x0d1513, 0x161f1c, 0x090f0d, 0xf0f6f3, 0x9fb2a9, 0x788a82, 0x4fd6a2])
        case .atlantic: ([0xf1f6fc, 0xffffff, 0xe4edf7, 0x0c2036, 0x44586e, 0x576b82, 0x0f62c4],
                         [0x0a121d, 0x131d2b, 0x070d15, 0xeaf1f8, 0x98aabd, 0x75879c, 0x4dabff])
        case .plum: ([0xfcf3f6, 0xffffff, 0xf4e6ec, 0x2a1626, 0x644a5c, 0x776271, 0xb12a6b],
                     [0x150d14, 0x21161f, 0x0e080d, 0xf7ecf2, 0xb99eaf, 0x947d8c, 0xff86bd])
        }
    }

    func colors(_ scheme: ColorScheme) -> PageColors {
        PageColors(scheme == .dark ? values.dark : values.light, dark: scheme == .dark)
    }
}

/// One palette in one mode. Three surfaces, three strengths of text and one accent.
/// The accent marks activity only: what is playing, progress, a play button, a link.
/// A selection is drawn inverted instead, ink behind page-coloured text.
struct PageColors {
    /// Cards, sheets and the player sit on `raised`; fields and tiles sink into `sunken`.
    let page, raised, sunken: Color
    /// Titles and text, then metadata, then labels and quiet marks.
    let ink, muted, faint: Color
    /// Article text, a little softer than a title.
    let readerInk: Color
    /// The accent, and what is drawn on top of it.
    let accent, onAccent: Color

    var line: Color { ink.opacity(0.11) }
    var strongLine: Color { ink.opacity(0.18) }

    init(_ values: [Int], dark: Bool) {
        func parts(_ value: Int) -> [Double] { [16, 8, 0].map { Double((value >> $0) & 255) / 255 } }
        func rgb(_ value: [Double]) -> Color { Color(.sRGB, red: value[0], green: value[1], blue: value[2]) }
        let colors = values.map(parts)
        page = rgb(colors[0]); raised = rgb(colors[1]); sunken = rgb(colors[2])
        ink = rgb(colors[3]); muted = rgb(colors[4]); faint = rgb(colors[5])
        readerInk = rgb(zip(colors[3], colors[0]).map { $0 * 0.9 + $1 * 0.1 })
        accent = rgb(colors[6])
        onAccent = dark ? page : .white
    }
}

/// The text roles and the side margin every screen draws from.
enum Keep {
    static let margin: CGFloat = 20

    /// The interface's own face: mono in Classic, the system's elsewhere.
    static func chrome(_ style: ReadingStyle) -> Font.Design { style == .classic ? .monospaced : .default }

    /// A saved item's title, in a list or a player.
    static func title(_ style: ReadingStyle, _ face: Typeface?) -> Font {
        switch style.design(face) {
        case .monospaced: .system(.callout, design: .monospaced, weight: .semibold)
        case .serif: .system(.body, design: .serif, weight: .bold)
        default: .system(.body, design: .default, weight: .semibold)
        }
    }

    /// Sources, lengths, counts and times.
    static func meta(_ style: ReadingStyle) -> Font {
        (style == .classic ? Font.system(.caption, design: .monospaced)
                           : .system(.footnote, design: .default, weight: .medium)).monospacedDigit()
    }

    /// A control's own words: a chip, a player's title, a button.
    static func control(_ style: ReadingStyle, weight: Font.Weight = .semibold) -> Font {
        .system(style == .classic ? .footnote : .subheadline, design: chrome(style), weight: weight)
    }

    /// The small capitals over a group.
    static func label(_ style: ReadingStyle) -> Font { .system(.caption2, design: chrome(style), weight: .semibold) }
}

/// The thin line between two things on a page.
struct Hairline: View {
    var strong = false
    @Environment(\.pageColors) private var colors
    @Environment(\.displayScale) private var scale

    var body: some View {
        (strong ? colors.strongLine : colors.line).frame(height: 1 / scale).accessibilityHidden(true)
    }
}

extension View {
    /// A group's label: small capitals in the quietest text.
    func groupLabel(_ style: ReadingStyle, _ colors: PageColors) -> some View {
        font(Keep.label(style)).textCase(.uppercase).tracking(1).foregroundStyle(colors.faint)
    }
}

extension EnvironmentValues {
    @Entry var pageColors = Palette.standard.colors(.light)
}

struct KeepAppearance: ViewModifier {
    // What follows the user into the share sheet: the mode, the palette, and a request to forget
    // the sites they signed in to there. The app clears its own store separately.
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
