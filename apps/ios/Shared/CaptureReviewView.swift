import SwiftUI

struct CaptureReviewView: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let review: CaptureReview
    let keep: () -> Void
    let replace: () -> Void
    @Environment(\.pageColors) private var colors
    @AppStorage("readingStyle") private var style = ReadingStyle.standard
    @AppStorage("typeface") private var typeface: Typeface?

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Review new copy").font(.system(.title2, design: style.design(typeface), weight: .bold))
            Text("\(review.candidate.text.utf16.count) characters · \(review.candidate.saved_chars) in original")
                .font(Keep.meta).foregroundStyle(colors.muted)
            ScrollView {
                Text(verbatim: review.candidate.text).font(.system(.body, design: style.design(typeface))).foregroundStyle(colors.readerInk)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(14)
            }
            .background(colors.sunken, in: RoundedRectangle(cornerRadius: style.radius))
            Text("Replacing removes any public link and audio.").font(.footnote)
            let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout()) : AnyLayout(HStackLayout())
            layout {
                Button("Keep original", action: keep)
                    .buttonStyle(KeepActionStyle())
                    .keyboardShortcut(.defaultAction)
                if !typeSize.isAccessibilitySize { Spacer() }
                Button("Use new copy", role: .destructive, action: replace)
                    .foregroundStyle(.red).frame(minHeight: 44)
            }
        }
    }
}
