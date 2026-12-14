import SwiftUI

struct Brand: View {
    @Environment(\.pageColors) private var colors
    var width: CGFloat = 156
    var body: some View {
        if let logo = UIImage(named: "url-keep-logo.png") {
            Image(uiImage: logo)
                .renderingMode(.template)
                .resizable()
                .scaledToFit()
                .frame(width: width)
                // Its own size however little height it is offered, so it never shrinks in a full card.
                .fixedSize()
                .foregroundStyle(colors.ink)
                .accessibilityLabel("URL Keep")
        } else {
            Text("url-keep").font(.title2.bold())
        }
    }
}
