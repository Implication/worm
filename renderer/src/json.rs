//! Minimal JSON for the server API client — deliberately serde-free so the
//! wasm bundle stays well inside the issue's <2 MB budget (same philosophy
//! as the regex-free cue matcher in `cues.rs`). Only what JSON-over-fetch
//! needs: objects, arrays, strings with escapes, numbers. Pure std, so the
//! unit tests below run on the host (`cargo test`).

#[derive(Debug)]
pub(crate) enum Json {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}

impl Json {
    pub(crate) fn get(&self, key: &str) -> Option<&Json> {
        match self {
            Json::Obj(members) => members.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
    pub(crate) fn as_u64(&self) -> Option<u64> {
        match self {
            Json::Num(n) if *n >= 0.0 && n.fract() == 0.0 => Some(*n as u64),
            _ => None,
        }
    }
    pub(crate) fn as_str(&self) -> Option<&str> {
        match self {
            Json::Str(s) => Some(s),
            _ => None,
        }
    }
    pub(crate) fn as_num(&self) -> Option<f64> {
        match self {
            Json::Num(n) => Some(*n),
            _ => None,
        }
    }
    pub(crate) fn as_arr(&self) -> Option<&[Json]> {
        match self {
            Json::Arr(a) => Some(a),
            _ => None,
        }
    }
}

pub(crate) fn parse_json(text: &str) -> Result<Json, String> {
    let mut p = Parser {
        b: text.as_bytes(),
        i: 0,
    };
    let v = p.value()?;
    p.ws();
    if p.i != p.b.len() {
        return Err("trailing characters after JSON value".to_string());
    }
    Ok(v)
}

/// Escape free text for embedding in a JSON string (request bodies only).
/// UTF-8 passes through raw — JSON allows it; only the mandatory escapes and
/// C0 controls need handling.
pub(crate) fn json_escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

struct Parser<'a> {
    b: &'a [u8],
    i: usize,
}

impl Parser<'_> {
    fn ws(&mut self) {
        while self.i < self.b.len() && matches!(self.b[self.i], b' ' | b'\t' | b'\n' | b'\r') {
            self.i += 1;
        }
    }

    fn peek(&self) -> Result<u8, String> {
        self.b
            .get(self.i)
            .copied()
            .ok_or_else(|| "unexpected end of JSON".to_string())
    }

    fn expect(&mut self, byte: u8) -> Result<(), String> {
        if self.peek()? != byte {
            return Err(format!("expected '{}' at byte {}", byte as char, self.i));
        }
        self.i += 1;
        Ok(())
    }

    fn literal(&mut self, word: &str, value: Json) -> Result<Json, String> {
        if self.b[self.i..].starts_with(word.as_bytes()) {
            self.i += word.len();
            Ok(value)
        } else {
            Err(format!("expected '{word}' at byte {}", self.i))
        }
    }

    fn value(&mut self) -> Result<Json, String> {
        self.ws();
        match self.peek()? {
            b'{' => self.object(),
            b'[' => self.array(),
            b'"' => Ok(Json::Str(self.string()?)),
            b't' => self.literal("true", Json::Bool(true)),
            b'f' => self.literal("false", Json::Bool(false)),
            b'n' => self.literal("null", Json::Null),
            b'-' | b'0'..=b'9' => self.number(),
            other => Err(format!("unexpected byte {other:#04x} at {}", self.i)),
        }
    }

    fn object(&mut self) -> Result<Json, String> {
        self.expect(b'{')?;
        let mut members = Vec::new();
        self.ws();
        if self.peek()? == b'}' {
            self.i += 1;
            return Ok(Json::Obj(members));
        }
        loop {
            self.ws();
            let key = self.string()?;
            self.ws();
            self.expect(b':')?;
            let value = self.value()?;
            members.push((key, value));
            self.ws();
            match self.peek()? {
                b',' => self.i += 1,
                b'}' => {
                    self.i += 1;
                    return Ok(Json::Obj(members));
                }
                _ => return Err(format!("expected ',' or '}}' at byte {}", self.i)),
            }
        }
    }

    fn array(&mut self) -> Result<Json, String> {
        self.expect(b'[')?;
        let mut items = Vec::new();
        self.ws();
        if self.peek()? == b']' {
            self.i += 1;
            return Ok(Json::Arr(items));
        }
        loop {
            items.push(self.value()?);
            self.ws();
            match self.peek()? {
                b',' => self.i += 1,
                b']' => {
                    self.i += 1;
                    return Ok(Json::Arr(items));
                }
                _ => return Err(format!("expected ',' or ']' at byte {}", self.i)),
            }
        }
    }

    fn number(&mut self) -> Result<Json, String> {
        let start = self.i;
        if self.peek()? == b'-' {
            self.i += 1;
        }
        while self.i < self.b.len()
            && matches!(self.b[self.i], b'0'..=b'9' | b'.' | b'e' | b'E' | b'+' | b'-')
        {
            self.i += 1;
        }
        let span =
            std::str::from_utf8(&self.b[start..self.i]).map_err(|_| "bad number UTF-8")?;
        span.parse::<f64>()
            .map(Json::Num)
            .map_err(|_| format!("bad number '{span}' at {start}"))
    }

    fn string(&mut self) -> Result<String, String> {
        self.ws();
        self.expect(b'"')?;
        let mut out = String::new();
        loop {
            // Copy the plain run up to the next quote/backslash.
            let start = self.i;
            while self.i < self.b.len() && self.b[self.i] != b'"' && self.b[self.i] != b'\\' {
                self.i += 1;
            }
            if self.i >= self.b.len() {
                return Err("unterminated string".to_string());
            }
            out.push_str(&String::from_utf8_lossy(&self.b[start..self.i]));
            match self.b[self.i] {
                b'"' => {
                    self.i += 1;
                    return Ok(out);
                }
                _ => {
                    // Backslash escape.
                    self.i += 1;
                    let e = self.peek()?;
                    self.i += 1;
                    match e {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{8}'),
                        b'f' => out.push('\u{c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let cp = self.hex4()?;
                            if (0xd800..0xdc00).contains(&cp) {
                                // High surrogate: try to combine with a
                                // following \uDCxx low surrogate. Lone
                                // surrogates and out-of-range code points
                                // become U+FFFD instead of panicking — a
                                // mangled label must never take the renderer
                                // down.
                                let mut combined = None;
                                if self.b.get(self.i) == Some(&b'\\')
                                    && self.b.get(self.i + 1) == Some(&b'u')
                                {
                                    if let Ok(lo) = self.hex4_at(self.i + 2) {
                                        if (0xdc00..0xe000).contains(&lo) {
                                            combined = char::from_u32(
                                                0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00),
                                            );
                                        }
                                    }
                                }
                                match combined {
                                    Some(c2) => {
                                        out.push(c2);
                                        // hex4_at already advanced self.i past \uDCxx.
                                    }
                                    None => out.push('\u{fffd}'),
                                }
                            } else {
                                out.push(char::from_u32(cp).unwrap_or('\u{fffd}'));
                            }
                        }
                        other => {
                            return Err(format!(
                                "bad escape '\\{}' at byte {}",
                                other as char,
                                self.i
                            ))
                        }
                    }
                }
            }
        }
    }

    fn hex4(&mut self) -> Result<u32, String> {
        self.hex4_at(self.i)
    }

    fn hex4_at(&mut self, at: usize) -> Result<u32, String> {
        let mut cp = 0u32;
        for k in 0..4 {
            let d = *self
                .b
                .get(at + k)
                .ok_or_else(|| "truncated \\u escape".to_string())?;
            let v = (d as char)
                .to_digit(16)
                .ok_or_else(|| format!("bad \\u digit at byte {}", at + k))?;
            cp = cp * 16 + v;
        }
        self.i = at + 4;
        Ok(cp)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_real_step_response() {
        // Verbatim shape from POST /api/step on the live component.
        let v = parse_json(
            r#"{"action":1,"label":"left","probs":[0.003978542983531952,0.9782302379608154,0.017791176214814186]}"#,
        )
        .unwrap();
        assert_eq!(v.get("action").and_then(Json::as_u64), Some(1));
        assert_eq!(v.get("label").and_then(Json::as_str), Some("left"));
        let probs = v.get("probs").and_then(Json::as_arr).unwrap();
        assert_eq!(probs.len(), 3);
        assert!((probs[1].as_num().unwrap() - 0.978).abs() < 1e-3);
    }

    #[test]
    fn parses_the_real_director_response() {
        let v = parse_json(
            r#"{"food":"SINGLE","obstacles":"MAZE","speed":"TURBO","theme":"VOLCANO","walls":"SOLID"}"#,
        )
        .unwrap();
        assert_eq!(v.get("speed").and_then(Json::as_str), Some("TURBO"));
        assert_eq!(v.get("theme").and_then(Json::as_str), Some("VOLCANO"));
        assert_eq!(v.get("walls").and_then(Json::as_str), Some("SOLID"));
        assert_eq!(v.get("obstacles").and_then(Json::as_str), Some("MAZE"));
        assert_eq!(v.get("food").and_then(Json::as_str), Some("SINGLE"));
        assert!(v.get("nope").is_none());
    }

    #[test]
    fn string_escapes_and_unicode() {
        let v = parse_json(r#"{"label":"a\"b\\c\nd\te\u0041\u00e9"}"#).unwrap();
        assert_eq!(
            v.get("label").and_then(Json::as_str),
            Some("a\"b\\c\nd\teAé")
        );
    }

    #[test]
    fn surrogate_pairs_and_lone_surrogates() {
        // U+1F600 = \uD83D\uDE00
        let v = parse_json(r#"{"s":"\uD83D\uDE00"}"#).unwrap();
        assert_eq!(v.get("s").and_then(Json::as_str), Some("\u{1F600}"));
        // Lone high surrogate → replacement char, never a panic.
        // (r##"…"## because the content itself ends in a quote.)
        let v = parse_json(r##"{"s":"\uD83D!"}"##).unwrap();
        assert_eq!(v.get("s").and_then(Json::as_str), Some("\u{fffd}!"));
    }

    #[test]
    fn numbers_with_exponents() {
        let v = parse_json("[1.5e-3, -2, 0.0, 12]").unwrap();
        let items = v.as_arr().unwrap();
        assert!((items[0].as_num().unwrap() - 0.0015).abs() < 1e-12);
        assert_eq!(items[1].as_num().unwrap(), -2.0);
        assert_eq!(items[2].as_num().unwrap(), 0.0);
        assert_eq!(items[3].as_u64(), Some(12));
    }

    #[test]
    fn rejects_malformed_input() {
        assert!(parse_json("").is_err());
        assert!(parse_json("{\"a\":").is_err());
        assert!(parse_json("{\"a\":1}}").is_err()); // trailing characters
        assert!(parse_json("[1,2").is_err()); // unterminated
        assert!(parse_json("\"unterminated").is_err());
        assert!(parse_json("{\"a\":tru}").is_err());
        assert_eq!(Json::Null.as_u64(), None);
        assert_eq!(Json::Bool(true).as_str(), None);
    }

    #[test]
    fn nested_and_empty_containers() {
        let v =
            parse_json(r#"{"a":{},"b":[],"c":{"d":[{"e":null,"f":false}]}}"#).unwrap();
        assert!(matches!(v.get("a"), Some(Json::Obj(m)) if m.is_empty()));
        assert!(matches!(v.get("b"), Some(Json::Arr(a)) if a.is_empty()));
        let nested = v
            .get("c")
            .and_then(|c| c.get("d"))
            .and_then(Json::as_arr);
        assert_eq!(nested.map(|a| a.len()), Some(1));
    }

    #[test]
    fn escape_roundtrips_through_the_parser() {
        let nasty = "quote\" back\\ slash/ newline\n tab\t bell\u{7} emoji\u{1F600}";
        let body = format!("{{\"text\":\"{}\"}}", json_escape(nasty));
        let v = parse_json(&body).unwrap();
        assert_eq!(v.get("text").and_then(Json::as_str), Some(nasty));
    }

    #[test]
    fn whitespace_tolerant() {
        let v = parse_json("  { \"a\" : [ 1 , 2 ] , \"b\" : { } }  ").unwrap();
        assert_eq!(v.get("a").and_then(Json::as_arr).map(|a| a.len()), Some(2));
        assert!(matches!(v.get("b"), Some(Json::Obj(m)) if m.is_empty()));
    }
}