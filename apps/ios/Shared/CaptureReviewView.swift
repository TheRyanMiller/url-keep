import SwiftUI

struct CaptureReviewView: View {
    let review: CaptureReview
    let keep: () -> Void
    let replace: () -> Void
    @Environment(\.pageColors) private var colors

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Review new copy").font(.headline.monospaced())
            Text("\(review.candidate.text.utf16.count) characters · saved \(review.candidate.saved_chars)")
                .font(.caption.monospaced()).foregroundStyle(.secondary)
            ScrollView {
                Text(verbatim: review.candidate.text).font(.callout)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            Text("Replacing removes any public link and audio.").font(.footnote)
            HStack {
                Button("Keep original", action: keep)
                    .buttonStyle(.borderedProminent).tint(colors.accent).foregroundStyle(colors.page)
                    .keyboardShortcut(.defaultAction)
                Spacer()
                Button("Use new copy", role: .destructive, action: replace)
                    .foregroundStyle(.red).frame(minHeight: 44)
            }
        }
    }
}
