export const ARTICLE_SANITIZER_HOSTILE_FIXTURES = [
  {
    name: "active and unsupported markup",
    html: `
      <h2 style="color:red">Safe heading</h2>
      <p class="tracking" onclick="steal()">Readable text</p>
      <p title="not allowed here">Attribute scope</p>
      <script>alert(1)</script>
      <form><input value="secret"><button>submit</button></form>
      <iframe src="https://evil.example"></iframe>
      <svg><script>alert(2)</script><circle /></svg>
      <a href="javascript:alert(3)" data-id="bad">unsafe link</a>
      <a href="mailto:reader@example.com">unsupported mail link</a>
      <a href="ftp://example.com/file">unsupported ftp link</a>
      <a href="https://example.com/read">safe link</a>
      <img src="https://example.com/image.jpg" alt="safe" onerror="steal()">
    `,
    retained: [
      "Safe heading",
      "Readable text",
      'href="https://example.com/read"',
      'target="_blank"',
      'rel="noopener noreferrer"',
      'src="https://example.com/image.jpg"',
      'alt="safe"',
    ],
    removed: [
      "<script",
      "<form",
      "<input",
      "<button",
      "<iframe",
      "<svg",
      "<circle",
      "onclick",
      "onerror",
      "javascript:",
      "mailto:",
      "ftp://",
      "data-id",
      "style=",
      "class=",
      'title="not allowed here"',
    ],
  },
] as const;
