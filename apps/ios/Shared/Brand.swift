import SwiftUI

struct Brand: View {
    var width: CGFloat = 156
    var body: some View {
        if let logo = UIImage(named: "url-keep-logo.png") {
            Image(uiImage: logo)
                .renderingMode(.template)
                .resizable()
                .scaledToFit()
                .frame(width: width)
                .foregroundStyle(Color.primary)
                .accessibilityLabel("URL Keep")
        } else {
            Text("url-keep").font(.title2.bold())
        }
    }
}
