import SwiftUI

struct CaptureReviewView: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let review: CaptureReview
    let keep: () -> Void
    let replace: () -> Void
    @Environment(\.pageColors) private var colors

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Review new copy").font(.headline)
            Text("\(review.candidate.text.utf16.count) characters · saved \(review.candidate.saved_chars)")
                .font(Keep.meta).foregroundStyle(colors.muted)
            ScrollView {
                Text(verbatim: review.candidate.text).font(.callout)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            Text("Replacing removes any public link and audio.").font(.footnote)
            let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout()) : AnyLayout(HStackLayout())
            layout {
                Button("Keep original", action: keep)
                    .buttonStyle(.borderedProminent).tint(colors.accent).foregroundStyle(colors.onAccent)
                    .keyboardShortcut(.defaultAction)
                if !typeSize.isAccessibilitySize { Spacer() }
                Button("Use new copy", role: .destructive, action: replace)
                    .foregroundStyle(.red).frame(minHeight: 44)
            }
        }
    }
}
