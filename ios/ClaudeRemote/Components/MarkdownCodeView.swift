import SwiftUI

struct MarkdownSegment: Identifiable, Equatable {
    enum Kind: Equatable {
        case text(String)
        case code(language: String?, content: String)
    }

    let id: Int
    let kind: Kind
}

enum MarkdownParser {
    static func parse(_ input: String) -> [MarkdownSegment] {
        guard !input.isEmpty else { return [] }

        var segments: [MarkdownSegment] = []
        var textLines: [String] = []
        var codeLines: [String] = []
        var inCode = false
        var language: String?

        func nextId() -> Int { segments.count }
        func flushText() {
            let value = textLines
                .joined(separator: "\n")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            if !value.isEmpty {
                segments.append(MarkdownSegment(id: nextId(), kind: .text(value)))
            }
            textLines.removeAll()
        }
        func flushCode() {
            let value = codeLines.joined(separator: "\n")
            if !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                segments.append(
                    MarkdownSegment(
                        id: nextId(),
                        kind: .code(
                            language: language,
                            content: value.trimmingCharacters(in: .newlines)
                        )
                    )
                )
            }
            codeLines.removeAll()
            language = nil
        }

        for line in input.components(separatedBy: .newlines) {
            if line.hasPrefix("```") {
                if inCode {
                    flushCode()
                    inCode = false
                } else {
                    flushText()
                    inCode = true
                    let tag = line.dropFirst(3).trimmingCharacters(in: .whitespaces)
                    language = tag.isEmpty ? nil : tag.lowercased()
                }
            } else if inCode {
                codeLines.append(line)
            } else {
                textLines.append(line)
            }
        }

        if inCode {
            flushCode()
        } else {
            flushText()
        }
        return segments
    }
}

struct MarkdownCodeView: View {
    let text: String

    private var segments: [MarkdownSegment] {
        MarkdownParser.parse(text)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(segments) { segment in
                switch segment.kind {
                case .text(let value):
                    Text(inlineMarkdown(value))
                        .font(.body)
                        .foregroundColor(.primary)
                        .lineSpacing(3)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)

                case .code(let language, let content):
                    CodeBlockView(code: content, language: language)
                }
            }
        }
    }

    private func inlineMarkdown(_ value: String) -> AttributedString {
        let options = AttributedString.MarkdownParsingOptions(
            interpretedSyntax: .inlineOnlyPreservingWhitespace
        )
        return (try? AttributedString(markdown: value, options: options))
            ?? AttributedString(value)
    }
}

struct CodeBlockView: View {
    let code: String
    var language: String? = nil
    var isError: Bool = false

    private var languageLabel: String {
        if let language, !language.isEmpty {
            return language.uppercased()
        }
        return "CODE"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(languageLabel)
                    .font(.caption2)
                    .foregroundColor(.secondary)
                Spacer()
                CopyIconButton(text: code)
            }
            .padding(.horizontal, 12)
            .padding(.top, 8)
            .padding(.bottom, 2)

            ScrollView(.horizontal, showsIndicators: false) {
                Text(code)
                    .font(.system(.footnote, design: .monospaced))
                    .foregroundColor(isError ? .red : .primary)
                    .lineSpacing(2)
                    .padding(.horizontal, 12)
                    .padding(.bottom, 10)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: true, vertical: false)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .fill(Color(.secondarySystemBackground))
        )
    }
}
