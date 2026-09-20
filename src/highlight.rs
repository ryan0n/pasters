use std::io;

use syntect::parsing::SyntaxSet;
use syntect::highlighting::{ThemeSet, Theme};

pub struct Highlighter {
    theme: Theme,
    syntaxes: SyntaxSet,
}

impl Highlighter {
    pub fn default() -> Option<Self> {
        let mut reader = io::Cursor::new(include_str!("../static/GitHub.tmtheme"));
        Some(Highlighter {
            theme: ThemeSet::load_from_reader(&mut reader).ok()?,
            syntaxes: SyntaxSet::load_defaults_newlines(),
        })
    }

    /// Best-guesses a file extension from the paste's contents, based on the
    /// first line (shebangs, modelines, etc.). Returns `None` if nothing matches.
    pub fn guess_ext(&self, content: &str) -> Option<&str> {
        // syntect matches its first-line regexes against the whole string it is
        // given, and `^` matches at every line start, so pass only the first line.
        self.syntaxes
            .find_syntax_by_first_line(content.lines().next()?)
            .and_then(|syntax| syntax.file_extensions.first())
            .map(String::as_str)
    }

    pub fn highlight(&self, code: &str, lang: &str) -> io::Result<String> {
        let syntax = self.syntaxes.find_syntax_by_token(lang)
            .ok_or_else(|| io::Error::new(io::ErrorKind::Other, "missing syntax"))?;

        syntect::html::highlighted_html_for_string(code, &self.syntaxes, syntax, &self.theme)
            .map_err(|e| io::Error::new(io::ErrorKind::Other, e))
    }

    pub fn render_markdown(&self, markdown: &str) -> io::Result<String> {
        let options = comrak::ComrakOptions {
            extension: {
                let mut opts = comrak::ComrakExtensionOptions::default();
                opts.strikethrough = true;
                opts.tagfilter = true;
                opts.table = true;
                opts.autolink = true;
                opts.tasklist = true;
                opts.superscript = true;
                opts.footnotes = true;
                opts.front_matter_delimiter = Some("---".into());
                opts.header_ids = Some(String::new());
                opts
            },
            parse: Default::default(),
            render: {
                let mut opts = comrak::ComrakRenderOptions::default();
                opts.github_pre_lang = true;
                // NB: we use CSP to ensure no JS leaks.
                opts.unsafe_ = true;
                opts
            },
        };

        let arena = comrak::Arena::new();
        let ast = comrak::parse_document(&arena, markdown, &options);
        self.highlight_ast(ast);

        let mut html = Vec::new();
        comrak::format_html(ast, &options, &mut html)?;
        String::from_utf8(html).map_err(|e| io::Error::new(io::ErrorKind::Other, e))
    }

    fn highlight_ast<'a>(&self, ast: &'a comrak::nodes::AstNode<'a>) {
        use comrak::arena_tree::NodeEdge;
        use comrak::nodes::{NodeValue, NodeHtmlBlock};

        for node in ast.traverse() {
            if let NodeEdge::Start(node) = node {
                let mut data = node.data.borrow_mut();
                if let NodeValue::CodeBlock(ref mut block) = data.value {
                    if let Ok(highlighted) = self.highlight(&block.literal, &block.info) {
                        data.value = NodeValue::HtmlBlock(NodeHtmlBlock {
                            literal: highlighted,
                            ..Default::default()
                        });
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Highlighter;

    #[test]
    fn guess_ext_only_looks_at_the_first_line() {
        let highlighter = Highlighter::default().unwrap();
        assert_eq!(highlighter.guess_ext("#!/bin/bash\necho hi\n"), Some("sh"));
        assert_eq!(highlighter.guess_ext("<?xml version=\"1.0\"?>\n<a/>\n"), Some("xml"));
        assert_eq!(highlighter.guess_ext("Some notes\n\n```\n#!/bin/bash\necho hi\n```\n"), None);
        assert_eq!(highlighter.guess_ext(""), None);
    }
}
