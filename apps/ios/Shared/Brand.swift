import SwiftUI

struct Brand: View {
    var body: some View {
        if let logo = UIImage(named: "url-keep-logo.png") {
            Image(uiImage: logo)
                .renderingMode(.template)
                .resizable()
                .scaledToFit()
                .frame(width: 156)
                .foregroundStyle(Color.primary)
                .accessibilityLabel("URL Keep")
        } else {
            Text("url-keep").font(.title2.bold())
        }
    }
}
