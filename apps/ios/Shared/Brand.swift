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
                .foregroundStyle(colors.ink)
                .accessibilityLabel("URL Keep")
        } else {
            Text("url-keep").font(.title2.bold())
        }
    }
}
